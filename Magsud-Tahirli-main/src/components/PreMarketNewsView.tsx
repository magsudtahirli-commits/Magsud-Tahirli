import React, { useCallback, useEffect, useState } from 'react';
import {
  NewsSentiment,
  PreMarketCatalystType,
  PreMarketNewsItem,
  PreMarketNewsSortBy,
  PreMarketSessionFilter,
} from '../types/premarketNews';
import {
  Building2,
  Clock,
  ExternalLink,
  Flame,
  LineChart,
  Newspaper,
  RefreshCw,
  Search,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';

interface PreMarketNewsViewProps {
  onOpenTechnicalAnalyzer: (symbol: string) => void;
  onOpenFundamentalAnalyzer: (symbol: string) => void;
}

const CATALYST_OPTIONS: Array<PreMarketCatalystType | 'ALL'> = [
  'ALL',
  'EARNINGS',
  'GUIDANCE',
  'FDA / CLINICAL',
  'M&A / DEAL',
  'ANALYST RATING',
  'SEC FILING',
  'CONTRACT / PRODUCT',
  'GENERAL',
];

function sentimentClass(s: NewsSentiment): string {
  switch (s) {
    case 'BULLISH':
      return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
    case 'BEARISH':
      return 'bg-rose-500/20 text-rose-300 border-rose-500/40';
    default:
      return 'bg-slate-500/20 text-slate-300 border-slate-500/35';
  }
}

function sessionBadge(session: PreMarketNewsItem['session']): { label: string; cls: string } {
  switch (session) {
    case 'PRE_MARKET':
      return {
        label: 'PRE-MARKET (04:00–09:30 ET)',
        cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
      };
    case 'OVERNIGHT_BEFORE_OPEN':
      return {
        label: 'OVERNIGHT (BEFORE OPEN)',
        cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35',
      };
    default:
      return {
        label: 'REGULAR HOURS',
        cls: 'bg-slate-700/40 text-slate-300 border-slate-600/40',
      };
  }
}

export const PreMarketNewsView: React.FC<PreMarketNewsViewProps> = ({
  onOpenTechnicalAnalyzer,
  onOpenFundamentalAnalyzer,
}) => {
  const [sessionFilter, setSessionFilter] = useState<PreMarketSessionFilter>('before_open');
  const [catalystType, setCatalystType] = useState<PreMarketCatalystType | 'ALL'>('ALL');
  const [sentiment, setSentiment] = useState<NewsSentiment | 'ALL'>('ALL');
  const [sector, setSector] = useState('ALL');
  const [keyword, setKeyword] = useState('');
  const [customTickers, setCustomTickers] = useState('');
  const [minAbsMovePct, setMinAbsMovePct] = useState('');
  const [sortBy, setSortBy] = useState<PreMarketNewsSortBy>('latest_time');
  const [lookbackHours, setLookbackHours] = useState('72');

  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<PreMarketNewsItem[]>([]);
  const [meta, setMeta] = useState<{ scannedTickers: number; scannedAtEt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runScan = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/premarket-news/screener', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionFilter,
          catalystType,
          sentiment,
          sector,
          keyword,
          tickers: customTickers.trim(),
          minAbsMovePct: minAbsMovePct.trim() === '' ? null : Number(minAbsMovePct),
          sortBy,
          lookbackHours: Number(lookbackHours) || 72,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || `HTTP ${res.status}`);
      }
      setItems(Array.isArray(json?.items) ? json.items : []);
      setMeta({
        scannedTickers: Number(json?.scannedTickers ?? 0),
        scannedAtEt: String(json?.scannedAtEt || ''),
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to scan pre-market news');
    } finally {
      setLoading(false);
    }
  }, [sessionFilter, catalystType, sentiment, sector, keyword, customTickers, minAbsMovePct, sortBy, lookbackHours]);

  useEffect(() => {
    void runScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="space-y-4">
      {/* Control Card */}
      <div className="bg-[#0e1118] border border-[#1f2533] rounded-xl p-3.5 sm:p-4 space-y-3 shadow-lg">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-xs sm:text-sm font-bold text-white font-mono flex items-center gap-1.5">
              <Newspaper className="w-4 h-4 text-amber-400" />
              <span>PRE-MARKET NEWS &amp; CATALYST SCREENER</span>
            </h2>
            <p className="text-[10.5px] text-slate-400 font-mono mt-0.5">
              Live Yahoo Finance News, RSS &amp; SEC EDGAR 8-K catalysts released before market open (09:30:00 ET), stamped down to the second.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void runScan()}
            disabled={loading}
            className="px-4 py-1.5 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-black font-bold rounded-lg text-[11px] font-mono inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'Scanning Feeds...' : 'Scan Pre-Market News'}</span>
          </button>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-[11px] font-mono">
          <label className="space-y-1 col-span-2 sm:col-span-2 lg:col-span-2">
            <span className="text-[9.5px] text-slate-400 uppercase block">Market Session Window</span>
            <select
              value={sessionFilter}
              onChange={(e) => setSessionFilter(e.target.value as PreMarketSessionFilter)}
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-amber-500"
            >
              <option value="before_open">Before Open (Pre-Market + Overnight)</option>
              <option value="strict_premarket">Strict Pre-Market (04:00:00–09:29:59 ET)</option>
              <option value="all_recent">All Breaking News (24h/72h)</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Catalyst Type</span>
            <select
              value={catalystType}
              onChange={(e) => setCatalystType(e.target.value as PreMarketCatalystType | 'ALL')}
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-amber-500"
            >
              {CATALYST_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Sentiment</span>
            <select
              value={sentiment}
              onChange={(e) => setSentiment(e.target.value as NewsSentiment | 'ALL')}
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-amber-500"
            >
              <option value="ALL">All Sentiments</option>
              <option value="BULLISH">Bullish</option>
              <option value="BEARISH">Bearish</option>
              <option value="NEUTRAL">Neutral</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Min Pre-Mkt Move %</span>
            <input
              type="number"
              step="0.5"
              value={minAbsMovePct}
              onChange={(e) => setMinAbsMovePct(e.target.value)}
              placeholder="Any"
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Lookback</span>
            <select
              value={lookbackHours}
              onChange={(e) => setLookbackHours(e.target.value)}
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-amber-500"
            >
              <option value="24">Last 24h</option>
              <option value="48">Last 48h</option>
              <option value="72">Last 72h</option>
              <option value="120">Last 5 Days</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Sort By</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as PreMarketNewsSortBy)}
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-amber-500"
            >
              <option value="latest_time">Latest Time (HH:MM:SS)</option>
              <option value="highest_impact">Highest Catalyst Impact</option>
              <option value="biggest_move">Biggest Pre-Market %</option>
            </select>
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-mono">
          <div className="flex items-center gap-2 bg-[#090c12] border border-[#252d3f] rounded px-2.5 py-1.5">
            <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="Headline keyword (e.g. FDA, guidance, beats, contract)..."
              className="w-full bg-transparent text-slate-100 focus:outline-none"
            />
          </div>
          <input
            type="text"
            value={customTickers}
            onChange={(e) => setCustomTickers(e.target.value)}
            placeholder="Custom tickers (e.g. NVDA, AAPL, MRNA, TSLA) — blank scans liquid leaders"
            className="bg-[#090c12] border border-[#252d3f] rounded px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-amber-500"
          />
          <select
            value={sector}
            onChange={(e) => setSector(e.target.value)}
            className="bg-[#090c12] border border-[#252d3f] rounded px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-amber-500"
          >
            <option value="ALL">All Sectors</option>
            <option value="Technology">Technology</option>
            <option value="Health Care">Healthcare &amp; Biotech</option>
            <option value="Financials">Financials</option>
            <option value="Consumer">Consumer</option>
            <option value="Industrials">Industrials</option>
            <option value="Energy">Energy</option>
            <option value="Communication">Communication</option>
          </select>
        </div>

        {meta && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400 pt-1 border-t border-[#1c2333]">
            <span>
              Found <strong className="text-amber-300">{items.length}</strong> news/filing catalysts across{' '}
              <strong className="text-slate-200">{meta.scannedTickers}</strong> monitored stocks
            </span>
            <span className="inline-flex items-center gap-1 tabular-nums text-cyan-300">
              <Clock className="w-3 h-3" />
              Last scanned: {meta.scannedAtEt}
            </span>
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-200 text-[11px] font-mono">
            {error}
          </div>
        )}
      </div>

      {/* News Catalyst Feed */}
      <div className="space-y-2.5">
        {items.length === 0 ? (
          <div className="bg-[#0e1118] border border-[#1f2533] rounded-xl p-8 text-center font-mono text-xs text-slate-400">
            {loading
              ? 'Scanning Yahoo News, Yahoo RSS & SEC EDGAR 8-K filings down to the second...'
              : 'No headlines matched the selected session/catalyst filters. Try switching Session Window to "Before Open" or "All Breaking News" and clicking Scan.'}
          </div>
        ) : (
          items.map((item) => {
            const sess = sessionBadge(item.session);
            const move = item.preMarketChangePct;
            return (
              <article
                key={item.id}
                className="bg-[#0e1118] border border-[#1f2533] hover:border-[#2e384d] rounded-xl p-3.5 transition-colors font-mono space-y-2"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 font-extrabold text-xs">
                      {item.symbol}
                    </span>
                    <span className="text-[11px] text-slate-300 font-medium">{item.companyName}</span>

                    {move !== null && (
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold inline-flex items-center gap-1 tabular-nums border ${
                          move >= 0
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                            : 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                        }`}
                      >
                        {move >= 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                        <span>
                          Pre-Mkt {move >= 0 ? '+' : ''}
                          {move.toFixed(2)}%
                        </span>
                        {item.preMarketPrice !== null && (
                          <span className="text-slate-300 font-normal">(@ ${item.preMarketPrice.toFixed(2)})</span>
                        )}
                      </span>
                    )}

                    <span className={`px-1.5 py-0.5 rounded border text-[9.5px] font-bold ${sess.cls}`}>
                      {sess.label}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#141925] border border-[#262f42] text-[9.5px] text-slate-200">
                      {item.catalystType}
                    </span>
                    <span className={`px-1.5 py-0.5 rounded border text-[9.5px] font-bold ${sentimentClass(item.sentiment)}`}>
                      {item.sentiment}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 text-[10.5px]">
                    <span className="inline-flex items-center gap-1 text-amber-300 font-bold">
                      <Flame className="w-3 h-3" />
                      Impact {item.catalystScore}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#090c12] border border-[#222a3a] text-cyan-200 tabular-nums inline-flex items-center gap-1">
                      <Clock className="w-2.5 h-2.5 text-cyan-400" />
                      {item.publishedAtEt}
                    </span>
                  </div>
                </div>

                <div className="space-y-1">
                  <a
                    href={item.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs sm:text-[13px] font-bold text-white hover:text-cyan-300 transition-colors inline-flex items-center gap-1.5"
                  >
                    <span>{item.title}</span>
                    <ExternalLink className="w-3 h-3 text-slate-400 shrink-0" />
                  </a>
                  {item.summary && (
                    <p className="text-[10.5px] text-slate-400 leading-relaxed line-clamp-2">{item.summary}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#19202e] text-[10px]">
                  <div className="text-slate-500">
                    Publisher: <span className="text-slate-300">{item.publisher}</span> · Feed:{' '}
                    <span className="text-slate-300">{item.sourceFeed}</span>
                    {item.price !== null && (
                      <span>
                        {' '}
                        · Last Close/Reg: <span className="text-slate-300 tabular-nums">${item.price.toFixed(2)}</span>
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenFundamentalAnalyzer(item.symbol)}
                      className="px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Building2 className="w-2.5 h-2.5" />
                      <span>Fundamental</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenTechnicalAnalyzer(item.symbol)}
                      className="px-2 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <LineChart className="w-2.5 h-2.5" />
                      <span>Tech Signal</span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
};
