import React, { useEffect, useState } from 'react';
import {
  MarketType,
  SignalType,
  WatchlistItem,
  WatchlistNotification,
  WatchlistTriggerMode,
} from '../types/market';
import { formatPrice } from '../engine/indicators';
import { resolveHoldingDuration } from '../engine/precisionFilter';
import {
  WATCHLIST_TRIGGER_OPTIONS,
  formatWatchlistTriggerLabel,
} from '../engine/watchlistLogic';
import {
  Bell,
  BellOff,
  Check,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  ArrowRight,
  AlertTriangle,
} from 'lucide-react';

interface WatchlistViewProps {
  items: WatchlistItem[];
  notifications: WatchlistNotification[];
  checking: boolean;
  prefill?: {
    symbol: string;
    market: MarketType;
    holdDays: number;
    nonce: number;
  } | null;
  onAddItem: (input: {
    symbol: string;
    market: MarketType;
    holdDays: number;
    triggerMode: WatchlistTriggerMode;
  }) => Promise<{ ok: boolean; error?: string; updatedExisting?: boolean }>;
  onUpdateTriggerMode: (id: string, triggerMode: WatchlistTriggerMode) => void;
  onTogglePause: (id: string) => void;
  onRemoveItem: (id: string) => void;
  onCheckNow: () => Promise<void>;
  onTestNotification: (item?: WatchlistItem) => void;
  onMarkAllRead: () => void;
  onClearNotifications: () => void;
  onAnalyzeTicker: (symbol: string, market: MarketType, holdDays: number) => void;
}

const HOLD_PRESETS: { label: string; days: number }[] = [
  { label: 'Same Day', days: 0 },
  { label: '1d', days: 1 },
  { label: '3d', days: 3 },
  { label: '7d', days: 7 },
  { label: '14d', days: 14 },
  { label: '30d', days: 30 },
];

const QUICK_SYMBOLS: { symbol: string; market: MarketType }[] = [
  { symbol: 'AAPL', market: 'stocks' },
  { symbol: 'NVDA', market: 'stocks' },
  { symbol: 'TSLA', market: 'stocks' },
  { symbol: 'MSFT', market: 'stocks' },
  { symbol: 'BTC-USD', market: 'crypto' },
  { symbol: 'EURUSD', market: 'forex' },
];

function signalBadgeClass(signal: SignalType | null): string {
  switch (signal) {
    case 'STRONG BUY':
      return 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300';
    case 'BUY / BULLISH BIAS':
      return 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400';
    case 'STRONG SELL':
      return 'bg-rose-500/20 border-rose-500/40 text-rose-300';
    case 'SELL / BEARISH BIAS':
      return 'bg-rose-500/10 border-rose-500/30 text-rose-400';
    case 'NEUTRAL / WAIT':
      return 'bg-amber-500/10 border-amber-500/30 text-amber-300';
    default:
      return 'bg-slate-800/80 border-slate-700 text-slate-400';
  }
}

function formatTimeLabel(iso: string | null): string {
  if (!iso) return 'Pending';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return 'Pending';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export const WatchlistView: React.FC<WatchlistViewProps> = ({
  items,
  notifications,
  checking,
  prefill,
  onAddItem,
  onUpdateTriggerMode,
  onTogglePause,
  onRemoveItem,
  onCheckNow,
  onTestNotification,
  onMarkAllRead,
  onClearNotifications,
  onAnalyzeTicker,
}) => {
  const [symbol, setSymbol] = useState('NVDA');
  const [market, setMarket] = useState<MarketType>('stocks');
  const [holdDaysInput, setHoldDaysInput] = useState('14');
  const [triggerMode, setTriggerMode] = useState<WatchlistTriggerMode>('ANY_CHANGE');
  const [submitting, setSubmitting] = useState(false);
  const [formFeedback, setFormFeedback] = useState<{ type: 'error' | 'info'; text: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission;
  });

  useEffect(() => {
    if (!prefill) return;
    setSymbol(prefill.symbol);
    setMarket(prefill.market);
    setHoldDaysInput(String(prefill.holdDays));
    setFormFeedback(null);
  }, [prefill]);

  const parsedHoldDays =
    holdDaysInput.trim() === '' || isNaN(Number(holdDaysInput))
      ? 14
      : resolveHoldingDuration(Number(holdDaysInput)).holdDays;
  const holdHorizon = resolveHoldingDuration(parsedHoldDays);

  const unreadCount = notifications.filter((n) => !n.read).length;

  const requestBrowserNotifications = async () => {
    if (typeof Notification === 'undefined') {
      setNotifPermission('unsupported');
      return;
    }
    try {
      const result = await Notification.requestPermission();
      setNotifPermission(result);
    } catch {
      // ignore permission prompt errors
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = symbol.trim().toUpperCase();
    if (!cleaned) {
      setFormFeedback({ type: 'error', text: 'Enter a ticker symbol (e.g. AAPL, NVDA, BTC-USD).' });
      return;
    }

    setSubmitting(true);
    setFormFeedback(null);
    try {
      const res = await onAddItem({
        symbol: cleaned,
        market,
        holdDays: parsedHoldDays,
        triggerMode,
      });
      if (!res.ok) {
        setFormFeedback({ type: 'error', text: res.error || 'Could not add ticker to watchlist.' });
      } else {
        setFormFeedback({
          type: 'info',
          text: res.updatedExisting
            ? `Updated watch rule for ${cleaned} (${holdHorizon.shortLabel}) to ${formatWatchlistTriggerLabel(triggerMode)}.`
            : `Added ${cleaned} (${holdHorizon.shortLabel}) · Watching for ${formatWatchlistTriggerLabel(triggerMode)}.`,
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const filteredItems = items.filter((item) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      item.symbol.toLowerCase().includes(q) ||
      item.market.toLowerCase().includes(q) ||
      (item.lastSignal || '').toLowerCase().includes(q) ||
      formatWatchlistTriggerLabel(item.triggerMode).toLowerCase().includes(q)
    );
  });

  return (
    <div className="flex flex-col gap-4 min-w-0">
      {/* Add Ticker to Watchlist Card */}
      <section
        aria-label="Add ticker to watchlist"
        className="p-4 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#202636]">
          <div className="flex flex-col gap-0.5">
            <h2 className="text-sm font-semibold text-white tracking-tight">
              Watchlist &amp; Signal Change Alerts
            </h2>
            <p className="text-[11px] font-mono text-slate-400">
              Add any ticker, pick a specific target signal or Any Signal Change, and get notified automatically when its signal shifts.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {notifPermission === 'granted' ? (
              <span className="text-[11px] font-mono text-emerald-400 whitespace-nowrap">
                Browser Notifications: Enabled
              </span>
            ) : notifPermission === 'denied' ? (
              <span className="text-[11px] font-mono text-amber-400 whitespace-nowrap">
                Browser Notifications Blocked (In-App Alerts Active)
              </span>
            ) : notifPermission === 'default' ? (
              <button
                type="button"
                onClick={requestBrowserNotifications}
                className="px-3 py-1.5 bg-[#0f131c] hover:bg-[#192030] border border-cyan-500/40 rounded-lg text-[11px] font-mono text-cyan-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" />
                <span>Enable Browser Notifications</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => {
                onTestNotification();
                setFormFeedback({
                  type: 'info',
                  text: `Sent test notification for ${items[0]?.symbol || 'AAPL'}. Check the banner above and Notifications panel.`,
                });
              }}
              className="px-3 py-1.5 bg-[#0f131c] hover:bg-[#192030] border border-amber-500/40 rounded-lg text-[11px] font-mono text-amber-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5" />
              <span>Send Test Notification</span>
            </button>

            <button
              type="button"
              onClick={() => void onCheckNow()}
              disabled={checking || items.length === 0}
              className="px-3 py-1.5 bg-[#0f131c] hover:bg-[#192030] disabled:opacity-50 border border-[#273044] rounded-lg text-[11px] font-mono text-slate-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-cyan-400 ${checking ? 'animate-spin' : ''}`} />
              <span>{checking ? 'Checking...' : 'Check Signals Now'}</span>
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          {/* Ticker Symbol */}
          <div className="md:col-span-2 flex flex-col gap-1">
            <label htmlFor="watchlist-symbol" className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
              Ticker Symbol
            </label>
            <input
              id="watchlist-symbol"
              type="text"
              value={symbol}
              onChange={(e) => {
                setSymbol(e.target.value.toUpperCase());
                if (formFeedback) setFormFeedback(null);
              }}
              placeholder="e.g. AAPL, BTC-USD"
              className="w-full px-3 py-2 bg-[#0a0c12] border border-[#1e2536] rounded-lg text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500/60"
            />
          </div>

          {/* Market */}
          <div className="md:col-span-3 flex flex-col gap-1">
            <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
              Market
            </span>
            <div className="grid grid-cols-3 bg-[#0a0c12] border border-[#1e2536] rounded-lg p-0.5 gap-0.5">
              {(['stocks', 'crypto', 'forex'] as MarketType[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMarket(m)}
                  aria-pressed={market === m}
                  className={`py-1.5 rounded text-[10px] font-mono font-semibold uppercase transition-colors cursor-pointer whitespace-nowrap ${
                    market === m
                      ? 'bg-[#1c2333] text-white border border-[#2f3a54]'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          {/* Holding Period */}
          <div className="md:col-span-2 flex flex-col gap-1">
            <label htmlFor="watchlist-hold-days" className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
              Hold Period
            </label>
            <div className="relative flex items-center">
              <input
                id="watchlist-hold-days"
                type="text"
                inputMode="numeric"
                value={holdDaysInput}
                onChange={(e) => setHoldDaysInput(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="14"
                className="w-full pl-3 pr-11 py-2 bg-[#0a0c12] border border-[#1e2536] rounded-lg text-xs font-mono text-white tabular-nums focus:outline-none focus:border-cyan-500/60"
              />
              <span className="absolute right-3 text-[10px] font-mono text-slate-500 pointer-events-none">
                days
              </span>
            </div>
          </div>

          {/* Target Signal / Any Change */}
          <div className="md:col-span-3 flex flex-col gap-1">
            <label htmlFor="watchlist-trigger-mode" className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
              Notify On
            </label>
            <select
              id="watchlist-trigger-mode"
              value={triggerMode}
              onChange={(e) => setTriggerMode(e.target.value as WatchlistTriggerMode)}
              className="w-full px-2.5 py-2 bg-[#0a0c12] border border-[#1e2536] rounded-lg text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500/60 cursor-pointer"
            >
              {WATCHLIST_TRIGGER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Submit */}
          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={submitting}
              className="w-full px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-mono font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{submitting ? 'Adding...' : 'Add to Watchlist'}</span>
            </button>
          </div>
        </form>

        {/* Quick Picks & Hold Presets */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono text-slate-400">
          <div className="flex flex-wrap items-center gap-1.5">
            <span>Quick ticker:</span>
            {QUICK_SYMBOLS.map((q) => (
              <button
                key={q.symbol}
                type="button"
                onClick={() => {
                  setSymbol(q.symbol);
                  setMarket(q.market);
                  setFormFeedback(null);
                }}
                className="px-2 py-0.5 bg-[#0c0e14] hover:bg-[#191f2e] border border-[#1e2536] rounded text-slate-300 transition-colors cursor-pointer"
              >
                {q.symbol}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <span>Hold:</span>
            {HOLD_PRESETS.map((p) => (
              <button
                key={p.days}
                type="button"
                onClick={() => setHoldDaysInput(String(p.days))}
                className={`px-2 py-0.5 rounded border transition-colors cursor-pointer ${
                  parsedHoldDays === p.days
                    ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                    : 'bg-[#0c0e14] border-[#1e2536] text-slate-400 hover:text-slate-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {formFeedback && (
          <div
            role="status"
            className={`px-3 py-2 rounded-lg border text-[11px] font-mono flex items-center gap-2 ${
              formFeedback.type === 'error'
                ? 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
            }`}
          >
            {formFeedback.type === 'error' ? (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Check className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{formFeedback.text}</span>
          </div>
        )}
      </section>

      {/* Main Split: Watched Tickers Table + Notification History */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Watched Tickers (8 cols) */}
        <section
          aria-label="Watched tickers"
          className="lg:col-span-8 p-4 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-3 min-w-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold text-white font-mono tracking-wide uppercase">
                Watched Tickers
              </h3>
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                {items.length} ticker{items.length === 1 ? '' : 's'} · Auto-check every 45s
              </span>
            </div>

            <div className="relative w-full sm:w-56">
              <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Filter watchlist"
                placeholder="Filter ticker or signal..."
                className="w-full pl-7 pr-2.5 py-1.5 bg-[#0c0e14] border border-[#1e2330] rounded-lg text-[11px] text-slate-200 placeholder-slate-500 font-mono focus:outline-none focus:border-cyan-500/50"
              />
            </div>
          </div>

          {items.length === 0 ? (
            <div className="py-10 px-4 flex flex-col items-center justify-center gap-2 text-center text-slate-400 font-mono text-xs border border-dashed border-[#232938] rounded-lg bg-[#0c0e14]">
              <Bell className="w-5 h-5 text-slate-500" />
              <p className="text-slate-300 font-semibold">Your watchlist is empty</p>
              <p className="text-[11px] text-slate-500 max-w-md">
                Add any stock, crypto, or forex ticker above and set it to watch for a specific signal (like STRONG BUY) or Any Signal Change.
              </p>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="py-8 text-center text-slate-500 font-mono text-xs">
              No watched tickers match &quot;{searchQuery}&quot;.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-[#202534]">
              <table className="w-full text-left text-[10.5px] font-mono divide-y divide-[#202534]">
                <thead className="bg-[#0f121a] text-slate-400 text-[9.5px] uppercase tracking-wider">
                  <tr>
                    <th className="py-2 px-2">Ticker</th>
                    <th className="py-2 px-2 text-right whitespace-nowrap">Last Price</th>
                    <th className="py-2 px-2 whitespace-nowrap">Current Signal</th>
                    <th className="py-2 px-2 whitespace-nowrap">Watch Rule</th>
                    <th className="py-2 px-2 text-right whitespace-nowrap">Checked</th>
                    <th className="py-2 px-2 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#181d29] bg-[#0c0e14]">
                  {filteredItems.map((item) => (
                    <tr key={item.id} className={item.paused ? 'opacity-60' : 'hover:bg-[#151924]'}>
                      <td className="py-2 px-2 whitespace-nowrap">
                        <div className="font-bold text-white">{item.symbol}</div>
                        <div className="text-[9.5px] text-slate-400">
                          {item.market.toUpperCase()} · {item.holdDays === 0 ? 'Same Day' : `${item.holdDays}d`}
                          {item.paused ? ' · Paused' : ''}
                        </div>
                      </td>

                      <td className="py-2 px-2 text-right text-slate-200 tabular-nums whitespace-nowrap">
                        {item.lastPrice !== null ? formatPrice(item.lastPrice) : '-'}
                      </td>

                      <td className="py-2 px-2 whitespace-nowrap">
                        {item.lastSignal ? (
                          <div className="flex flex-col items-start gap-0.5">
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[9px] font-bold whitespace-nowrap ${signalBadgeClass(
                                item.lastSignal
                              )}`}
                            >
                              {item.lastSignal}
                            </span>
                            {item.lastOrderInstruction && (
                              <span className="text-[9px] text-slate-400">
                                {item.lastOrderInstruction}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-500">Checking baseline...</span>
                        )}
                      </td>

                      <td className="py-2 px-2">
                        <select
                          aria-label={`Watch trigger for ${item.symbol}`}
                          value={item.triggerMode}
                          onChange={(e) =>
                            onUpdateTriggerMode(item.id, e.target.value as WatchlistTriggerMode)
                          }
                          className="max-w-[138px] px-1.5 py-1 bg-[#121622] border border-[#232a3b] rounded text-[10px] font-mono text-slate-200 focus:outline-none focus:border-cyan-500/60 cursor-pointer"
                        >
                          {WATCHLIST_TRIGGER_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="py-2 px-2 text-right text-[9.5px] text-slate-400 tabular-nums whitespace-nowrap">
                        {formatTimeLabel(item.lastCheckedAt)}
                      </td>

                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => onTestNotification(item)}
                            aria-label={`Test notification for ${item.symbol}`}
                            title={`Send test notification for ${item.symbol}`}
                            className="px-1.5 py-1 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 rounded text-[9.5px] text-amber-300 transition-colors cursor-pointer"
                          >
                            Test
                          </button>
                          <button
                            type="button"
                            onClick={() => onTogglePause(item.id)}
                            aria-label={item.paused ? `Resume ${item.symbol}` : `Pause ${item.symbol}`}
                            title={item.paused ? 'Resume watching' : 'Pause watching'}
                            className="p-1 bg-[#121622] hover:bg-[#1a2030] border border-[#232a3b] rounded text-slate-300 transition-colors cursor-pointer"
                          >
                            {item.paused ? <Play className="w-3 h-3 text-emerald-400" /> : <Pause className="w-3 h-3 text-amber-300" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => onAnalyzeTicker(item.symbol, item.market, item.holdDays)}
                            aria-label={`Analyze ${item.symbol}`}
                            title="Open in Analyzer"
                            className="px-1.5 py-1 bg-cyan-600/20 hover:bg-cyan-600/30 border border-cyan-500/40 rounded text-[9.5px] text-cyan-300 inline-flex items-center gap-0.5 transition-colors cursor-pointer"
                          >
                            <span>Chart</span>
                            <ArrowRight className="w-2.5 h-2.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveItem(item.id)}
                            aria-label={`Remove ${item.symbol} from watchlist`}
                            title="Remove from watchlist"
                            className="p-1 bg-[#121622] hover:bg-rose-500/20 border border-[#232a3b] hover:border-rose-500/40 rounded text-slate-400 hover:text-rose-300 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Notifications Log (4 cols) */}
        <section
          aria-label="Signal change notifications"
          className="lg:col-span-4 p-4 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-3 min-w-0"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold text-white font-mono tracking-wide uppercase">
                Notifications
              </h3>
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                {unreadCount > 0 ? `${unreadCount} unread` : `${notifications.length} total`}
              </span>
            </div>

            {notifications.length > 0 && (
              <div className="flex items-center gap-1.5">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={onMarkAllRead}
                    className="px-2 py-1 bg-[#0c0e14] hover:bg-[#191f2e] border border-[#232a3b] rounded text-[10px] font-mono text-cyan-300 transition-colors cursor-pointer"
                  >
                    Mark Read
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClearNotifications}
                  className="px-2 py-1 bg-[#0c0e14] hover:bg-[#191f2e] border border-[#232a3b] rounded text-[10px] font-mono text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                >
                  Clear
                </button>
              </div>
            )}
          </div>

          {notifications.length === 0 ? (
            <div className="py-10 px-4 flex flex-col items-center justify-center gap-2 text-center text-slate-400 font-mono text-xs border border-dashed border-[#232938] rounded-lg bg-[#0c0e14]">
              <BellOff className="w-5 h-5 text-slate-500" />
              <p className="text-slate-300 font-semibold">No signal changes yet</p>
              <p className="text-[11px] text-slate-500">
                When a watched ticker flips signal (or hits your selected target signal), a notification is logged here and shown across the app.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2 max-h-[420px] overflow-y-auto pr-0.5">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className={`p-2.5 rounded-lg border font-mono text-[11px] flex flex-col gap-1 ${
                    n.read
                      ? 'bg-[#0c0e14] border-[#1d2332] text-slate-300'
                      : 'bg-cyan-500/10 border-cyan-500/40 text-slate-100'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-white">
                      {n.symbol} · {formatPrice(n.price)}
                    </span>
                    <span className="text-[10px] text-slate-400 tabular-nums">
                      {formatTimeLabel(n.triggeredAt)}
                    </span>
                  </div>
                  <div className="text-[10.5px] text-slate-200">
                    {n.fromSignal ? `${n.fromSignal} → ` : ''}
                    <span className="font-semibold text-cyan-300">{n.toSignal}</span>
                  </div>
                  <div className="text-[10px] text-slate-400 flex items-center justify-between gap-2">
                    <span>{formatWatchlistTriggerLabel(n.triggerMode)}</span>
                    <button
                      type="button"
                      onClick={() => onAnalyzeTicker(n.symbol, n.market, n.holdDays)}
                      className="text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
                    >
                      Open Chart
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
