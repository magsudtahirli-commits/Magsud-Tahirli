import React, { useEffect, useRef, useState } from 'react';
import { Header } from './components/Header';
import { ScreenerView } from './components/ScreenerView';
import { AnalyzerView } from './components/AnalyzerView';
import { FundamentalScreenerView } from './components/FundamentalScreenerView';
import { FundamentalAnalyzerView } from './components/FundamentalAnalyzerView';
import { PreMarketNewsView } from './components/PreMarketNewsView';
import { AiExplainerView } from './components/AiExplainerView';
import { SpecsModal } from './components/SpecsModal';
import { TimeTravelBanner } from './components/TimeTravelPanel';
import {
  AiLaunchRequest,
  EvaluationResult,
  MarketType,
  WorkspaceTab,
  WorkspaceTabKind,
} from './types/market';
import { resolveHoldingDuration } from './engine/precisionFilter';

export default function App() {
  const nextIdRef = useRef(4);
  const launchNonceRef = useRef(1);
  const [tabs, setTabs] = useState<WorkspaceTab[]>([
    { id: 'screener-1', kind: 'screener', title: 'Screener 1' },
    { id: 'analyzer-2', kind: 'analyzer', title: 'AAPL · 14d Hold', symbol: 'AAPL', market: 'stocks', holdDays: 14 },
    { id: 'ai-3', kind: 'ai', title: 'AI Chat' },
  ]);
  const [activeTabId, setActiveTabId] = useState<string>('screener-1');
  const [isSpecsOpen, setIsSpecsOpen] = useState(false);
  const [availableEvaluations, setAvailableEvaluations] = useState<EvaluationResult[]>([]);
  const [aiLaunchRequest, setAiLaunchRequest] = useState<AiLaunchRequest | null>(null);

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

  const registerEvaluation = (ev: EvaluationResult) => {
    setAvailableEvaluations((prev) => [ev, ...prev.filter((item) => item.symbol !== ev.symbol)].slice(0, 12));
  };

  const handleAddTab = (kind: WorkspaceTabKind) => {
    if (kind === 'premarket_news') {
      const existing = tabs.find((t) => t.kind === 'premarket_news');
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }
    }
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
    } else if (kind === 'fundamental_screener') {
      const fNum = tabs.filter((t) => t.kind === 'fundamental_screener').length + 1;
      const newTab: WorkspaceTab = {
        id: `fund-screener-${num}`,
        kind: 'fundamental_screener',
        title: fNum > 1 ? `Fund. Screener ${fNum}` : 'Fund. Screener',
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    } else if (kind === 'fundamental_analyzer') {
      const newTab: WorkspaceTab = {
        id: `fund-analyzer-${num}`,
        kind: 'fundamental_analyzer',
        title: 'AAPL · Fund',
        symbol: 'AAPL',
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    } else if (kind === 'premarket_news') {
      const newTab: WorkspaceTab = {
        id: `premarket-news-${num}`,
        kind: 'premarket_news',
        title: 'Pre-Market News',
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    } else if (kind === 'ai') {
      const aiNum = tabs.filter((t) => t.kind === 'ai').length + 1;
      const newTab: WorkspaceTab = {
        id: `ai-${num}`,
        kind: 'ai',
        title: aiNum > 1 ? `AI Chat ${aiNum}` : 'AI Chat',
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

  const handleOpenAiExplainer = (
    symbol: string,
    holdDays: number = 14,
    evaluation?: EvaluationResult,
    initialPrompt?: string
  ) => {
    const cleanSym = symbol.trim().toUpperCase();
    const horizon = resolveHoldingDuration(holdDays);
    if (evaluation) {
      registerEvaluation(evaluation);
    }
    const existingAiTab = tabs.find((t) => t.kind === 'ai');
    if (existingAiTab) {
      setActiveTabId(existingAiTab.id);
    } else {
      const num = nextIdRef.current++;
      const newTab: WorkspaceTab = {
        id: `ai-${num}`,
        kind: 'ai',
        title: `AI · ${cleanSym}`,
        symbol: cleanSym,
        holdDays: horizon.holdDays,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    }
    setAiLaunchRequest({
      nonce: launchNonceRef.current++,
      symbol: cleanSym,
      holdDays: horizon.holdDays,
      evaluation,
      initialPrompt,
    });
  };

  const handleOpenFundamentalAnalyzerInNewTab = (symbol: string) => {
    const cleanSym = symbol.trim().toUpperCase();
    const existing = tabs.find(
      (t) => t.kind === 'fundamental_analyzer' && t.symbol === cleanSym
    );
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    const num = nextIdRef.current++;
    const newTab: WorkspaceTab = {
      id: `fund-analyzer-${num}`,
      kind: 'fundamental_analyzer',
      title: `${cleanSym} · Fund`,
      symbol: cleanSym,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  };

  const updateTabTitle = (tabId: string, title: string) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, title } : t)));
  };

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
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-[#090b10] text-slate-100 flex flex-col font-sans selection:bg-cyan-500/30 selection:text-cyan-200">
      {/* Carbon Ambient Top Glow */}
      <div className="fixed top-0 left-1/2 -translate-x-1/2 w-full max-w-[1000px] h-[280px] bg-gradient-to-b from-cyan-600/5 via-blue-700/5 to-transparent pointer-events-none blur-3xl -z-10" />

      {/* Global Backtest Time Travel Status Banner */}
      <TimeTravelBanner />

      {/* Header with Google/Chrome-style Workspace Tabs */}
      <Header
        tabs={tabs}
        activeTabId={activeTabId}
        onSelectTab={setActiveTabId}
        onCloseTab={handleCloseTab}
        onAddTab={handleAddTab}
        onOpenSpecs={() => setIsSpecsOpen(true)}
      />

      {/* Main Content Area: Keep all open tabs mounted so switching preserves scans & charts with 0ms delay */}
      <main className="flex-1 max-w-6xl w-full min-w-0 mx-auto px-3 sm:px-5 py-3 sm:py-4">
        {tabs.map((tab) => (
          <div key={tab.id} className={tab.id === activeTabId ? 'block' : 'hidden'}>
            {tab.kind === 'screener' ? (
              <ScreenerView
                defaultTitle={tab.title.split(' · ')[0].split(' (')[0]}
                onAnalyzeTicker={handleAnalyzeTickerInNewTab}
                onAskAiTicker={(sym, days) => handleOpenAiExplainer(sym, days)}
                onUpdateTabTitle={(title) => updateTabTitle(tab.id, title)}
              />
            ) : tab.kind === 'fundamental_screener' ? (
              <FundamentalScreenerView
                onOpenFundamentalAnalyzer={handleOpenFundamentalAnalyzerInNewTab}
                onOpenTechnicalAnalyzer={(sym) => handleAnalyzeTickerInNewTab(sym, 'stocks', 14)}
                onUpdateTabTitle={(title) => updateTabTitle(tab.id, title)}
              />
            ) : tab.kind === 'fundamental_analyzer' ? (
              <FundamentalAnalyzerView
                initialSymbol={tab.symbol || 'AAPL'}
                onOpenTechnicalAnalyzer={(sym) => handleAnalyzeTickerInNewTab(sym, 'stocks', 14)}
                onUpdateTabMeta={(title, sym) =>
                  setTabs((prev) =>
                    prev.map((t) => (t.id === tab.id ? { ...t, title, symbol: sym } : t))
                  )
                }
              />
            ) : tab.kind === 'premarket_news' ? (
              <PreMarketNewsView
                onOpenTechnicalAnalyzer={(sym) => handleAnalyzeTickerInNewTab(sym, 'stocks', 0)}
                onOpenFundamentalAnalyzer={handleOpenFundamentalAnalyzerInNewTab}
              />
            ) : tab.kind === 'ai' ? (
              <AiExplainerView
                initialSymbol={tab.symbol}
                initialHoldDays={tab.holdDays}
                availableEvaluations={availableEvaluations}
                launchRequest={aiLaunchRequest}
                onOpenAnalyzer={(sym, days) => handleAnalyzeTickerInNewTab(sym, 'stocks', days)}
                onEvaluationLoaded={(ev) => registerEvaluation(ev)}
                onUpdateTabMeta={(title, sym, days) =>
                  setTabs((prev) =>
                    prev.map((t) => (t.id === tab.id ? { ...t, title, symbol: sym, holdDays: days } : t))
                  )
                }
              />
            ) : (
              <AnalyzerView
                initialSymbol={tab.symbol || 'AAPL'}
                initialMarket={tab.market || 'stocks'}
                initialHoldDays={tab.holdDays ?? 14}
                onEvaluationReady={registerEvaluation}
                onAskAi={(ev, days) => handleOpenAiExplainer(ev.symbol, days, ev)}
                onUpdateTabMeta={(title, sym, mkt, days) =>
                  updateAnalyzerMeta(tab.id, title, sym, mkt, days)
                }
              />
            )}
          </div>
        ))}
      </main>

      {/* Footer */}
      <footer className="w-full border-t border-[#181d28] py-2.5 px-3 sm:px-5 text-center text-[10px] font-mono text-slate-500 bg-[#080a0f]">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-1">
          <span>Maqsud Trading AI · Whole-Market Screener &amp; Precision Signal Engine</span>
          <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-[9.5px] text-slate-600">
            <span>US Stocks &amp; Equities</span>
            <span className="hidden sm:inline">·</span>
            <span>Technical Signals · Fundamental Analysis · AI Signal Explainer</span>
          </div>
        </div>
      </footer>

      {/* Engine Specs Modal */}
      <SpecsModal isOpen={isSpecsOpen} onClose={() => setIsSpecsOpen(false)} />
    </div>
  );
}
