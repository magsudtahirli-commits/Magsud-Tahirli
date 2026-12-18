import React, { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { Header } from './components/Header';
import { ScreenerView } from './components/ScreenerView';
import { AnalyzerView } from './components/AnalyzerView';
import { FundamentalScreenerView } from './components/FundamentalScreenerView';
import { FundamentalAnalyzerView } from './components/FundamentalAnalyzerView';
import { AiExplainerView } from './components/AiExplainerView';
import { SpecsModal } from './components/SpecsModal';
import { AuthModal, syncUserProfileToFirestore } from './components/AuthModal';
import { TimeTravelBanner } from './components/TimeTravelPanel';
import { auth } from './lib/firebase';
import { AppUser, fromFirebaseUser } from './types/auth';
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
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [serverUser, setServerUser] = useState<AppUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [, setAuthRefreshCount] = useState(0);
  const [availableEvaluations, setAvailableEvaluations] = useState<EvaluationResult[]>([]);
  const [aiLaunchRequest, setAiLaunchRequest] = useState<AiLaunchRequest | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setFirebaseUser(currentUser);
      setAuthReady(true);
      if (currentUser && currentUser.emailVerified) {
        void syncUserProfileToFirestore(currentUser).catch(() => {});
      }
    });
    return () => unsubscribe();
  }, []);

  const user: AppUser | null = firebaseUser ? fromFirebaseUser(firebaseUser) : serverUser;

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
    setAvailableEvaluations((prev) =>
      [ev, ...prev.filter((item) => item.symbol !== ev.symbol)].slice(0, 12)
    );
  };

  const handleAddTab = (kind: WorkspaceTabKind) => {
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

  if (!authReady) {
    return (
      <div className="min-h-screen w-full bg-[#131722] text-[#D1D4DC] flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-7 h-7 rounded-full border-2 border-[#2A2E39] border-t-[#2962FF] animate-spin" />
          <span className="text-xs text-[#868993]">Loading Maqsud Trading...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthModal
        isOpen
        fullScreen
        onClose={() => {}}
        user={null}
        onSignupComplete={() => {
          setAuthRefreshCount((c) => c + 1);
          const current = auth.currentUser;
          if (current) {
            void current.reload().then(() => {
              setAuthRefreshCount((c) => c + 1);
            }).catch(() => {});
          }
        }}
        onServerAuthSuccess={(appUser) => setServerUser(appUser)}
        onServerSignOut={() => setServerUser(null)}
      />
    );
  }

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-[#131722] text-[#D1D4DC] flex flex-col font-sans selection:bg-[#2962FF]/35 selection:text-white">
      {/* Global Backtest Time Travel Status Banner */}
      <TimeTravelBanner />

      {/* TradingView-style Header & Workspace Tabs */}
      <Header
        tabs={tabs}
        activeTabId={activeTabId}
        onSelectTab={setActiveTabId}
        onCloseTab={handleCloseTab}
        onAddTab={handleAddTab}
        onOpenSpecs={() => setIsSpecsOpen(true)}
        user={user}
        onOpenAuth={() => setIsAuthOpen(true)}
      />

      {/* Full-width TradingView-style Workspace */}
      <main className="flex-1 w-full max-w-[1600px] min-w-0 mx-auto px-3 sm:px-4 py-3 sm:py-4">
        {tabs.map((tab) => (
          <div key={tab.id} className={tab.id === activeTabId ? 'block animate-tab-enter' : 'hidden'}>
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
                    prev.map((t) => (t.id === tabIdOrSelf(t.id, tab.id) ? { ...t, title, symbol: sym, holdDays: days } : t))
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

      {/* Quiet Footer */}
      <footer className="w-full border-t border-[#2A2E39] py-2.5 px-3 sm:px-4 text-[11px] text-[#868993] bg-[#131722]">
        <div className="w-full max-w-[1600px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-1">
          <span>Maqsud Trading · US Stocks Screener, Charting &amp; AI Research</span>
          <span className="text-[#5D606B]">
            Technical Signals · Fundamentals · Voice AI Chat
          </span>
        </div>
      </footer>

      {/* Modals */}
      <SpecsModal isOpen={isSpecsOpen} onClose={() => setIsSpecsOpen(false)} />
      <AuthModal
        isOpen={isAuthOpen}
        onClose={() => setIsAuthOpen(false)}
        user={user}
        onServerAuthSuccess={(appUser) => setServerUser(appUser)}
        onServerSignOut={() => setServerUser(null)}
      />
    </div>
  );
}

function tabIdOrSelf(id: string, target: string): string {
  return id === target ? target : '';
}
