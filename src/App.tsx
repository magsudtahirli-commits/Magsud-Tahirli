import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Header } from './components/Header';
import { ScreenerView } from './components/ScreenerView';
import { AnalyzerView } from './components/AnalyzerView';
import { WatchlistView } from './components/WatchlistView';
import { FundamentalScreenerView } from './components/FundamentalScreenerView';
import { FundamentalAnalyzerView } from './components/FundamentalAnalyzerView';
import { PreMarketNewsView } from './components/PreMarketNewsView';
import { SpecsModal } from './components/SpecsModal';
import { TimeTravelBanner } from './components/TimeTravelPanel';
import {
  MarketType,
  WatchlistItem,
  WatchlistNotification,
  WatchlistTriggerMode,
  WorkspaceTab,
  WorkspaceTabKind,
} from './types/market';
import { resolveHoldingDuration } from './engine/precisionFilter';
import { buildTestWatchlistNotification, createWatchlistItem } from './engine/watchlistLogic';
import { safeReadJsonResponse } from './engine/streamUtils';
import { Bell, X } from 'lucide-react';

const WATCHLIST_ITEMS_KEY = 'maqsud_watchlist_items_v1';
const WATCHLIST_NOTIFS_KEY = 'maqsud_watchlist_notifications_v1';

export default function App() {
  const nextIdRef = useRef(3);
  const [tabs, setTabs] = useState<WorkspaceTab[]>([
    { id: 'screener-1', kind: 'screener', title: 'Screener 1' },
    { id: 'analyzer-2', kind: 'analyzer', title: 'AAPL · 14d Hold', symbol: 'AAPL', market: 'stocks', holdDays: 14 },
  ]);
  const [activeTabId, setActiveTabId] = useState<string>('screener-1');
  const [isSpecsOpen, setIsSpecsOpen] = useState(false);

  const [watchlistItems, setWatchlistItems] = useState<WatchlistItem[]>(() => {
    try {
      const saved = localStorage.getItem(WATCHLIST_ITEMS_KEY);
      if (!saved) return [];
      const parsed = JSON.parse(saved) as WatchlistItem[];
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((it) => {
          const mkt = String((it as any)?.market || 'stocks').toLowerCase();
          const sym = String(it?.symbol || '').toUpperCase();
          return mkt === 'stocks' && !sym.endsWith('-USD') && !sym.endsWith('-USDT') && !sym.endsWith('=X');
        })
        .map((it) => ({ ...it, market: 'stocks' as MarketType }));
    } catch {
      return [];
    }
  });

  const [watchlistNotifications, setWatchlistNotifications] = useState<WatchlistNotification[]>(() => {
    try {
      const saved = localStorage.getItem(WATCHLIST_NOTIFS_KEY);
      return saved ? (JSON.parse(saved) as WatchlistNotification[]) : [];
    } catch {
      return [];
    }
  });

  const [checkingWatchlist, setCheckingWatchlist] = useState(false);
  const [bannerNotification, setBannerNotification] = useState<WatchlistNotification | null>(null);
  const [watchlistPrefill, setWatchlistPrefill] = useState<{
    symbol: string;
    market: MarketType;
    holdDays: number;
    nonce: number;
  } | null>(null);

  const watchlistRef = useRef(watchlistItems);
  watchlistRef.current = watchlistItems;

  useEffect(() => {
    try {
      localStorage.setItem(WATCHLIST_ITEMS_KEY, JSON.stringify(watchlistItems));
    } catch {
      // ignore storage quota errors
    }
  }, [watchlistItems]);

  useEffect(() => {
    try {
      localStorage.setItem(WATCHLIST_NOTIFS_KEY, JSON.stringify(watchlistNotifications.slice(0, 100)));
    } catch {
      // ignore storage quota errors
    }
  }, [watchlistNotifications]);

  const dispatchWatchlistNotifications = useCallback((newNotifs: WatchlistNotification[]) => {
    if (newNotifs.length === 0) return;
    setWatchlistNotifications((prev) => [...newNotifs, ...prev].slice(0, 100));
    setBannerNotification(newNotifs[0]);

    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      for (const n of newNotifs.slice(0, 3)) {
        try {
          new Notification(`${n.symbol} → ${n.toSignal}`, { body: n.message });
        } catch {
          // ignore native notification errors
        }
      }
    }
  }, []);

  const checkWatchlistItems = useCallback(
    async (itemsToCheck: WatchlistItem[]) => {
      const active = itemsToCheck.filter((it) => !it.paused);
      if (active.length === 0) return;

      setCheckingWatchlist(true);
      try {
        const res = await fetch('/api/watchlist/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: itemsToCheck }),
        });
        if (!res.ok) return;
        const json = await safeReadJsonResponse<{ items?: WatchlistItem[]; notifications?: WatchlistNotification[] }>(res);
        if (!json) return;
        if (Array.isArray(json.items)) {
          const updatedMap = new Map<string, WatchlistItem>(
            (json.items as WatchlistItem[]).map((it) => [it.id, it])
          );
          setWatchlistItems((prev) =>
            prev.map((curr) => updatedMap.get(curr.id) ?? curr)
          );
        }
        if (Array.isArray(json.notifications) && json.notifications.length > 0) {
          dispatchWatchlistNotifications(json.notifications as WatchlistNotification[]);
        }
      } catch {
        // ignore transient polling errors
      } finally {
        setCheckingWatchlist(false);
      }
    },
    [dispatchWatchlistNotifications]
  );

  // Automatic background signal change monitor every 45 seconds
  useEffect(() => {
    const timer = setInterval(() => {
      if (watchlistRef.current.some((it) => !it.paused)) {
        void checkWatchlistItems(watchlistRef.current);
      }
    }, 45_000);
    return () => clearInterval(timer);
  }, [checkWatchlistItems]);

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

  const openOrFocusWatchlistTab = (prefill?: {
    symbol: string;
    market: MarketType;
    holdDays: number;
  }) => {
    if (prefill) {
      setWatchlistPrefill({ ...prefill, nonce: Date.now() });
    }
    const existing = tabs.find((t) => t.kind === 'watchlist');
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    const num = nextIdRef.current++;
    const newTab: WorkspaceTab = {
      id: `watchlist-${num}`,
      kind: 'watchlist',
      title: 'Watchlist',
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  };

  const handleAddTab = (kind: WorkspaceTabKind) => {
    if (kind === 'watchlist') {
      openOrFocusWatchlistTab();
      return;
    }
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

  const handleAddWatchlistItem = async (input: {
    symbol: string;
    market: MarketType;
    holdDays: number;
    triggerMode: WatchlistTriggerMode;
  }): Promise<{ ok: boolean; error?: string; updatedExisting?: boolean }> => {
    const draft = createWatchlistItem(input);
    const existing = watchlistRef.current.find(
      (it) =>
        it.symbol === draft.symbol &&
        it.market === draft.market &&
        it.holdDays === draft.holdDays
    );

    if (existing) {
      const updated = { ...existing, triggerMode: draft.triggerMode, paused: false };
      setWatchlistItems((prev) => prev.map((it) => (it.id === existing.id ? updated : it)));
      void checkWatchlistItems([updated]);
      return { ok: true, updatedExisting: true };
    }

    setWatchlistItems((prev) => [draft, ...prev]);
    try {
      const res = await fetch('/api/watchlist/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [draft] }),
      });
      if (res.ok) {
        const json = await safeReadJsonResponse<{ items?: WatchlistItem[] }>(res);
        if (Array.isArray(json?.items) && json.items[0]) {
          const evaluated = json.items[0] as WatchlistItem;
          setWatchlistItems((prev) => prev.map((it) => (it.id === draft.id ? evaluated : it)));
        }
      }
    } catch {
      // keep added item even if initial check fails transiently
    }
    return { ok: true };
  };

  const handleUpdateTriggerMode = (id: string, triggerMode: WatchlistTriggerMode) => {
    setWatchlistItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, triggerMode } : it))
    );
  };

  const handleTogglePause = (id: string) => {
    setWatchlistItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, paused: !it.paused } : it))
    );
  };

  const handleRemoveWatchlistItem = (id: string) => {
    setWatchlistItems((prev) => prev.filter((it) => it.id !== id));
  };

  const handleMarkAllRead = () => {
    setWatchlistNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  };

  const handleClearNotifications = () => {
    setWatchlistNotifications([]);
    setBannerNotification(null);
  };

  const handleTestWatchlistNotification = (item?: WatchlistItem) => {
    const target = item ?? watchlistRef.current[0] ?? null;
    const testNotif = buildTestWatchlistNotification(target);
    dispatchWatchlistNotifications([testNotif]);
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

  const unreadNotificationsCount = watchlistNotifications.filter((n) => !n.read).length;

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
        watchlistCount={watchlistItems.length}
        unreadNotificationsCount={unreadNotificationsCount}
        onSelectTab={setActiveTabId}
        onCloseTab={handleCloseTab}
        onAddTab={handleAddTab}
        onOpenSpecs={() => setIsSpecsOpen(true)}
      />

      {bannerNotification && (
        <div className="max-w-6xl w-full mx-auto px-3 sm:px-5 pt-2.5">
          <div
            role="alert"
            className="p-2.5 bg-cyan-500/15 border border-cyan-500/40 rounded-lg flex items-center justify-between gap-2 text-[11px] font-mono text-cyan-100"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="truncate">{bannerNotification.message}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => openOrFocusWatchlistTab()}
                className="text-cyan-300 hover:text-white underline cursor-pointer"
              >
                View Watchlist
              </button>
              <button
                type="button"
                onClick={() => setBannerNotification(null)}
                aria-label="Dismiss notification banner"
                className="p-0.5 text-slate-300 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area: Keep all open tabs mounted so switching preserves scans & charts with 0ms delay */}
      <main className="flex-1 max-w-6xl w-full min-w-0 mx-auto px-3 sm:px-5 py-3 sm:py-4">
        {tabs.map((tab) => (
          <div key={tab.id} className={tab.id === activeTabId ? 'block' : 'hidden'}>
            {tab.kind === 'screener' ? (
              <ScreenerView
                defaultTitle={tab.title.split(' · ')[0].split(' (')[0]}
                onAnalyzeTicker={handleAnalyzeTickerInNewTab}
                onAddToWatchlist={(sym, mkt, days) =>
                  openOrFocusWatchlistTab({ symbol: sym, market: mkt, holdDays: days })
                }
                onUpdateTabTitle={(title) => updateTabTitle(tab.id, title)}
              />
            ) : tab.kind === 'watchlist' ? (
              <WatchlistView
                items={watchlistItems}
                notifications={watchlistNotifications}
                checking={checkingWatchlist}
                prefill={watchlistPrefill}
                onAddItem={handleAddWatchlistItem}
                onUpdateTriggerMode={handleUpdateTriggerMode}
                onTogglePause={handleTogglePause}
                onRemoveItem={handleRemoveWatchlistItem}
                onCheckNow={() => checkWatchlistItems(watchlistRef.current)}
                onTestNotification={handleTestWatchlistNotification}
                onMarkAllRead={handleMarkAllRead}
                onClearNotifications={handleClearNotifications}
                onAnalyzeTicker={handleAnalyzeTickerInNewTab}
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
            ) : (
              <AnalyzerView
                initialSymbol={tab.symbol || 'AAPL'}
                initialMarket={tab.market || 'stocks'}
                initialHoldDays={tab.holdDays ?? 14}
                onAddToWatchlist={(sym, mkt, days) =>
                  openOrFocusWatchlistTab({ symbol: sym, market: mkt, holdDays: days })
                }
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
            <span>Technical Signals · Fundamental Analysis · Pre-Market News Catalysts</span>
          </div>
        </div>
      </footer>

      {/* Engine Specs Modal */}
      <SpecsModal isOpen={isSpecsOpen} onClose={() => setIsSpecsOpen(false)} />
    </div>
  );
}
