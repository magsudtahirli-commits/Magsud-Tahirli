import React, { useState } from 'react';
import { Activity, Search, LineChart, Bell, Info, Plus, X, History } from 'lucide-react';
import { WorkspaceTab } from '../types/market';
import { getAsOfMs } from '../engine/timeTravel';
import TimeTravelPanel, { useTimeTravel } from './TimeTravelPanel';

interface HeaderProps {
  tabs: WorkspaceTab[];
  activeTabId: string;
  watchlistCount?: number;
  unreadNotificationsCount?: number;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onAddTab: (kind: 'screener' | 'analyzer' | 'watchlist') => void;
  onOpenSpecs: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  tabs,
  activeTabId,
  watchlistCount = 0,
  unreadNotificationsCount = 0,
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
    <header className="w-full bg-[#0b0d13] border-b border-[#1f2533] relative sm:sticky sm:top-0 z-40 backdrop-blur-md">
      {/* Row 1: Brand + New Tab Launchers + Backtest Time + Rules */}
      <div className="max-w-6xl mx-auto px-3 sm:px-5 py-1.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2 min-w-0">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-5 h-5 sm:w-6 sm:h-6 shrink-0 rounded bg-gradient-to-br from-cyan-500 via-blue-600 to-indigo-700 flex items-center justify-center shadow-md shadow-cyan-500/10">
              <Activity className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-white stroke-[2.2]" />
            </div>
            <div className="min-w-0">
              <h1 className="text-[11px] sm:text-xs font-extrabold text-white tracking-wider font-mono whitespace-nowrap">
                MAQSUD TRADING AI
              </h1>
              <p className="text-[9.5px] text-slate-400 font-mono hidden sm:block truncate">
                Stocks · Crypto · Forex · Multi-Tab Screener &amp; Signal Engine
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenSpecs}
            aria-label="Engine Rules"
            className="sm:hidden px-2 py-0.5 bg-[#141722] hover:bg-[#1a1f2e] border border-[#232938] rounded text-[10px] text-slate-300 font-mono flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="View Trading AI Indicator Rules & Scoring"
          >
            <Info className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
            <span>Rules</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="backtest-time-button"
            aria-expanded={timePanelOpen}
            onClick={() => setTimePanelOpen((prev) => !prev)}
            className={`justify-center px-2 py-1 border rounded text-[10px] font-mono inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isBacktestActive
                ? 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-500/50 text-amber-200 font-bold'
                : timePanelOpen
                ? 'bg-[#1c2333] border-cyan-500/50 text-cyan-200'
                : 'bg-[#141722] hover:bg-[#1b2130] border-[#252d3e] hover:border-amber-500/40 text-slate-200'
            }`}
            title="Pin AI & market data to any historical date and time for backtesting"
          >
            <History className={`w-2.5 h-2.5 shrink-0 ${isBacktestActive ? 'text-amber-300' : 'text-amber-400'}`} />
            <span>{isBacktestActive ? `As Of: ${timeTravel.date} ${timeTravel.time}` : 'Backtest Time: Live'}</span>
          </button>
          <button
            type="button"
            onClick={() => onAddTab('screener')}
            className="flex-1 sm:flex-initial justify-center px-2 py-1 bg-[#141722] hover:bg-[#1b2130] border border-[#252d3e] hover:border-cyan-500/40 rounded text-[10px] text-slate-200 font-mono inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Open a new Screener tab"
          >
            <Plus className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
            <span>Screener</span>
          </button>
          <button
            type="button"
            onClick={() => onAddTab('analyzer')}
            className="flex-1 sm:flex-initial justify-center px-2 py-1 bg-[#141722] hover:bg-[#1b2130] border border-[#252d3e] hover:border-cyan-500/40 rounded text-[10px] text-slate-200 font-mono inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Open a new Analyzer tab"
          >
            <Plus className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
            <span>Analyzer</span>
          </button>
          <button
            type="button"
            onClick={() => onAddTab('watchlist')}
            className="flex-1 sm:flex-initial justify-center px-2 py-1 bg-[#141722] hover:bg-[#1b2130] border border-[#252d3e] hover:border-amber-500/40 rounded text-[10px] text-slate-200 font-mono inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Open Watchlist & Signal Change Notifications"
          >
            <Bell className="w-2.5 h-2.5 text-amber-400 shrink-0" />
            <span>
              Watchlist
              {unreadNotificationsCount > 0
                ? ` (${unreadNotificationsCount} new)`
                : watchlistCount > 0
                ? ` (${watchlistCount})`
                : ''}
            </span>
          </button>
          <button
            type="button"
            onClick={onOpenSpecs}
            aria-label="Engine Rules"
            className="hidden sm:flex px-2 py-1 bg-[#141722] hover:bg-[#1a1f2e] border border-[#232938] rounded text-[10px] text-slate-300 font-mono items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="View Trading AI Indicator Rules & Scoring"
          >
            <Info className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
            <span>Engine Rules</span>
          </button>
        </div>
      </div>

      {timePanelOpen && (
        <div className="max-w-6xl mx-auto px-3 sm:px-5 pb-2.5">
          <TimeTravelPanel onClose={() => setTimePanelOpen(false)} />
        </div>
      )}

      {/* Row 2: Browser-style Workspace Tab Strip */}
      <div className="w-full bg-[#080a0f] border-t border-[#171c28]">
        <div
          role="tablist"
          aria-label="Open workspace tabs"
          className="max-w-6xl mx-auto px-3 sm:px-5 py-1 flex items-center gap-1 overflow-x-auto min-w-0"
        >
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const Icon =
              tab.kind === 'screener' ? Search : tab.kind === 'watchlist' ? Bell : LineChart;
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
                        ? tab.kind === 'screener'
                          ? 'text-emerald-400'
                          : tab.kind === 'watchlist'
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
        </div>
      </div>
    </header>
  );
};
