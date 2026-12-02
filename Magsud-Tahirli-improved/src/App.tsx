import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Header } from './components/Header';
import { ScreenerView } from './components/ScreenerView';
import { AnalyzerView } from './components/AnalyzerView';
import { FundamentalScreenerView } from './components/FundamentalScreenerView';
import { FundamentalAnalyzerView } from './components/FundamentalAnalyzerView';
import { SpecsModal } from './components/SpecsModal';
import { TimeTravelBanner } from './components/TimeTravelPanel';
import {
  MarketType,
  WorkspaceTab,
} from './types/market';
import { resolveHoldingDuration } from './engine/precisionFilter';

export default function App() {
  const nextIdRef = useRef(5);
  const [tabs, setTabs] = useState<WorkspaceTab[]>([
    { id: 'screener-1', kind: 'screener', title: 'Screener 1' },
    { id: 'analyzer-2', kind: 'analyzer', title: 'AAPL · 14d Hold', symbol: 'AAPL', market: 'stocks', holdDays: 14 },
    { id: 'fundamental-screener-3', kind: 'fundamental-screener', title: 'Fundamental Screener' },
    { id: 'fundamental-analyzer-4', kind: 'fundamental-analyzer', title: 'Fundamental Analyzer', symbol: 'AAPL' },
  ]);
  const [activeTabId, setActiveTabId] = useState<string>('screener-1');
  const [isSpecsOpen, setIsSpecsOpen] = useState(false);

  useEffect(() => {
    const currentUrl = window.location.origin + window.location.pathname;
    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical) {
      canonical.setAttribute('href', currentUrl);
    }
    const ogUrl = document.querySelector('meta[property="og:url"]');
    if (ogUrl) {
      ogUrl.setAttribute('content', currentUrl);
    }
    const ogImage = document.querySelector('meta[property="og:image"]');
    if (ogImage) {
      ogImage.setAttribute('content', `${window.location.origin}/favicon.ico`);
    }
  }, [activeTabId]);

  const handleAddTab = (
    kind: 'screener' | 'analyzer' | 'fundamental-screener' | 'fundamental-analyzer'
  ) => {
    const num = nextIdRef.current++;
    if (kind === 'screener') {
      const screenerNum = tabs.filter((t) => t.kind === 'screener').length + 1;
      const newTab: WorkspaceTab = {
        id: `screener-${num}`,
        kind: 'screener',
        title: `Screener ${screenerNum}`,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    } else if (kind === 'fundamental-screener') {
      const existing = tabs.find((t) => t.kind === 'fundamental-screener');
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }
      const newTab: WorkspaceTab = {
        id: `fundamental-screener-${num}`,
        kind: 'fundamental-screener',
        title: 'Fundamental Screener',
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    } else if (kind === 'fundamental-analyzer') {
      const existing = tabs.find((t) => t.kind === 'fundamental-analyzer');
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }
      const newTab: WorkspaceTab = {
        id: `fundamental-analyzer-${num}`,
        kind: 'fundamental-analyzer',
        title: 'Fundamental Analyzer',
        symbol: 'AAPL',
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    } else {
      const newTab: WorkspaceTab = {
        id: `analyzer-${num}`,
        kind: 'analyzer',
        title: 'AAPL · 14d Hold',
        symbol: 'AAPL',
        market: 'stocks',
        holdDays: 14,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    }
  };

  const handleOpenFundamentalAnalyzer = (symbol: string) => {
    const cleanSym = symbol.trim().toUpperCase();
    const existing = tabs.find(
      (t) => t.kind === 'fundamental-analyzer' && t.symbol === cleanSym
    );
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    const num = nextIdRef.current++;
    const newTab: WorkspaceTab = {
      id: `fundamental-analyzer-${num}`,
      kind: 'fundamental-analyzer',
      title: `${cleanSym} · Fundamentals`,
      symbol: cleanSym,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  };

  const handleCloseTab = (tabId: string) => {
    setTabs((prev) => {
      if (prev.length <= 1) return prev;
      const idx = prev.findIndex((t) => t.id === tabId);
      const next = prev.filter((t) => t.id !== tabId);
      if (tabId === activeTabId && next.length > 0) {
        const fallbackIdx = Math.min(idx, next.length - 1);
        setActiveTabId(next[fallbackIdx].id);
      }
      return next;
    });
  };

  const handleAnalyzeTickerInNewTab = (
    symbol: string,
    market: MarketType,
    holdDays: number = 14
  ) => {
    const horizon = resolveHoldingDuration(holdDays);
    const cleanSym = symbol.trim().toUpperCase();
    const existing = tabs.find(
      (t) =>
        t.kind === 'analyzer' &&
        t.symbol === cleanSym &&
        t.market === market &&
        t.holdDays === horizon.holdDays
    );
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }

    const num = nextIdRef.current++;
    const newTab: WorkspaceTab = {
      id: `analyzer-${num}`,
      kind: 'analyzer',
      title: `${cleanSym} · ${horizon.shortLabel}`,
      symbol: cleanSym,
      market,
      holdDays: horizon.holdDays,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  };

  const updateTabTitle = (tabId: string, title: string) => {
    setTabs((prev) =>
      prev.some((t) => t.id === tabId && t.title !== title)
        ? prev.map((t) => (t.id === tabId ? { ...t, title } : t))
        : prev
    );
  };

  const updateFundamentalTabMeta = useCallback((tabId: string, title: string, symbol: string) => {
    setTabs((prev) =>
      prev.some((t) => t.id === tabId && (t.title !== title || t.symbol !== symbol))
        ? prev.map((t) => (t.id === tabId ? { ...t, title, symbol } : t))
        : prev
    );
  }, []);

  const updateAnalyzerMeta = (
    tabId: string,
    title: string,
    symbol: string,
    market: MarketType,
    holdDays: number
  ) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, title, symbol, market, holdDays } : t))
    );
  };

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-[#06080d] text-slate-100 flex flex-col font-sans selection:bg-cyan-500/25 selection:text-cyan-100">
      {/* Subtle Obsidian Ambient Glow */}
      <div className="fixed top-0 left-1/2 -translate-x-1/2 w-full max-w-[1200px] h-[320px] bg-gradient-to-b from-cyan-500/[0.04] via-emerald-500/[0.02] to-transparent pointer-events-none blur-3xl -z-10" />

      {/* Global Backtest Time Travel Status Banner */}
      <TimeTravelBanner />

      {/* Header with Workspace Tabs */}
      <Header
        tabs={tabs}
        activeTabId={activeTabId}
        onSelectTab={setActiveTabId}
        onCloseTab={handleCloseTab}
        onAddTab={handleAddTab}
        onOpenSpecs={() => setIsSpecsOpen(true)}
      />

      {/* Main Content Area: Keep all open tabs mounted so switching preserves scans & charts with 0ms delay */}
      <main className="flex-1 max-w-[1440px] w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6">
        {tabs.map((tab) => (
          <div key={tab.id} className={tab.id === activeTabId ? 'block animate-tab-enter' : 'hidden'}>
            {tab.kind === 'screener' ? (
              <ScreenerView
                defaultTitle={tab.title.split(' · ')[0].split(' (')[0]}
                onAnalyzeTicker={handleAnalyzeTickerInNewTab}
                onUpdateTabTitle={(title) => updateTabTitle(tab.id, title)}
              />
            ) : tab.kind === 'fundamental-screener' ? (
              <FundamentalScreenerView
                defaultTitle="Fundamental Screener"
                onAnalyzeFundamental={handleOpenFundamentalAnalyzer}
                onUpdateTabTitle={(title) => updateTabTitle(tab.id, title)}
              />
            ) : tab.kind === 'fundamental-analyzer' ? (
              <FundamentalAnalyzerView
                initialSymbol={tab.symbol || 'AAPL'}
                onUpdateTabTitle={(title, sym) => updateFundamentalTabMeta(tab.id, title, sym)}
              />
            ) : (
              <AnalyzerView
                initialSymbol={tab.symbol || 'AAPL'}
                initialMarket={tab.market || 'stocks'}
                initialHoldDays={tab.holdDays ?? 14}
                onUpdateTabMeta={(title, sym, mkt, days) =>
                  updateAnalyzerMeta(tab.id, title, sym, mkt, days)
                }
              />
            )}
          </div>
        ))}
      </main>

      {/* Quiet Footer */}
      <footer className="w-full border-t border-white/[0.06] py-3.5 px-4 sm:px-6 lg:px-8 text-xs text-slate-500 bg-[#06080d]">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>Maqsud Trading AI</span>
          <span className="text-slate-600">
            For quantitative &amp; fundamental research only — not investment advice.
          </span>
        </div>
      </footer>

      {/* Engine Specs Modal */}
      <SpecsModal isOpen={isSpecsOpen} onClose={() => setIsSpecsOpen(false)} />
    </div>
  );
}
