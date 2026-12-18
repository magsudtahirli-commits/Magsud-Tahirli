import React from 'react';
import { X, ShieldCheck, Zap } from 'lucide-react';

interface SpecsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SpecsModal: React.FC<SpecsModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="w-full max-w-lg bg-[#11141c] border border-[#2A2E39] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-[#2A2E39] bg-[#151924]">
          <div className="flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5 text-cyan-400" />
            <h3 className="text-xs font-bold text-white font-mono tracking-wider">
              MAQSUD TRADING AI · QUANT ENGINE V4 RULES
            </h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close engine rules"
            className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-[#2A2E39] transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 overflow-y-auto space-y-3 text-[10.5px] font-mono text-slate-300">
          {/* Signal Score Classification */}
          <div className="p-3 bg-[#0c0e14] border border-[#2A2E39] rounded-lg space-y-2">
            <h4 className="text-cyan-400 font-bold uppercase tracking-wider text-[10px]">
              SIGNAL CALLS, BULLISH VS BEARISH COMPARISON &amp; PROBABILITY CALIBRATION
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[10px]">
              <div className="p-2 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                <strong className="block text-emerald-400">More Bullish Signals: BUY / STRONG BUY</strong>
                Triggered whenever Bullish indicators outnumber Bearish indicators across trend, momentum, volume, and ML votes
              </div>
              <div className="p-2 rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-300/90">
                <strong className="block text-emerald-400">BUY / SELL / NO TRADE Probs</strong>
                Empirically calibrated from chronological Purged + Embargoed Walk-Forward ML and aligned to signal majority
              </div>
              <div className="p-2 rounded bg-rose-500/15 border border-rose-500/30 text-rose-300">
                <strong className="block text-rose-400">More Bearish Signals: SELL / STRONG SELL</strong>
                Triggered whenever Bearish indicators outnumber Bullish indicators, with sell probability leading the 3-way distribution
              </div>
              <div className="p-2 rounded bg-amber-500/10 border border-amber-500/20 text-amber-300">
                <strong className="block text-amber-400">TIED: NEUTRAL / WAIT</strong>
                Returned when Bullish and Bearish signal counts are evenly matched with no directional majority
              </div>
            </div>
          </div>

          {/* Technical Indicators & Multi-Factor Accuracy */}
          <div className="p-3 bg-[#0c0e14] border border-[#2A2E39] rounded-lg space-y-1.5">
            <h4 className="text-cyan-400 font-bold uppercase tracking-wider text-[10px]">
              INSTITUTIONAL QUANT ARCHITECTURE
            </h4>
            <div className="space-y-1 text-[10px]">
              <div className="flex justify-between py-0.5 border-b border-[#1b202c]">
                <span>10 Orthogonal Features (Zero EMA double-counting, strict causal slicing)</span>
                <strong className="text-emerald-400 shrink-0 ml-2">Zero Leakage</strong>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#1b202c]">
                <span>Walk-Forward ML Ensemble: L2 Logistic + Boosted Stumps + Brier/Overfit Gap</span>
                <strong className="text-cyan-400 shrink-0 ml-2">Purged + Embargoed</strong>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#1b202c]">
                <span>9 Market Regimes (Trend, Range, Squeeze, Expansion, Volatility, Reversal)</span>
                <strong className="text-emerald-400 shrink-0 ml-2">Dynamic Weights</strong>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#1b202c]">
                <span>Market Structure: HH/HL, BOS, ChoCH, Liquidity Sweeps, Order Blocks</span>
                <strong className="text-cyan-400 shrink-0 ml-2">Causal Pivots</strong>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#1b202c]">
                <span>Trend Engine: VWAP (Above=Bull / Below=Bear), Supertrend &amp; EMA 1/9/19/21/200</span>
                <strong className="text-emerald-400 shrink-0 ml-2">Trend Trio</strong>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#1b202c]">
                <span>Trend Reversal: RSI, EMA 200 Cross, MACD, Breakouts &amp; Patterns, Buyer/Seller VWAP</span>
                <strong className="text-cyan-400 shrink-0 ml-2">Multi-Signal</strong>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#1b202c]">
                <span>Exhaustion &amp; POC Rule: Low Vol / Momentum exhaustion + VP POC &amp; RSI Reversal Targets</span>
                <strong className="text-amber-400 shrink-0 ml-2">POC + RSI</strong>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#1b202c]">
                <span>Indicators: EMA 5..200, SMA 20..200, Supertrend, VWAP, B/S VWAP, RSI, StochRSI, MACD, ROC, ADX, ATR, BB, Keltner, TTM, OBV, Donchian, Fib, VP</span>
                <strong className="text-emerald-400 shrink-0 ml-2">MTF (1m..1d)</strong>
              </div>
              <div className="flex justify-between py-0.5 border-b border-[#1b202c]">
                <span>Volume &amp; Data Integrity: Strict OHLCV validation &amp; honest TWAP fallback on thin feeds</span>
                <strong className="text-cyan-400 shrink-0 ml-2">Equities-Grade</strong>
              </div>
            </div>
          </div>

          {/* Price Action, Chart Breakouts, Liquidity & Volatility */}
          <div className="p-3 bg-[#0c0e14] border border-[#2A2E39] rounded-lg space-y-1.5">
            <h4 className="text-slate-300 font-bold uppercase tracking-wider text-[10px] flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-emerald-400" />
              PRICE ACTION, VOLUME-VERIFIED BREAKOUTS &amp; LIQUIDITY ZONES
            </h4>
            <p className="text-[10px] text-slate-400 leading-relaxed">
              Detects Double Top/Bottom, Head &amp; Shoulders, Ascending/Descending/Symmetrical Triangles, Rising/Falling Wedges,
              Bull/Bear Flags, Cup &amp; Handle, Inside-Bar Coils, and 18 Candlestick Patterns (Engulfing, Morning/Evening Star,
              Three White Soldiers/Black Crows, Marubozu, Hammer/Shooting Star, Piercing/Dark Cloud, Harami, Doji).
            </p>
            <p className="text-[10px] text-slate-400 leading-relaxed">
              Every breakout requires elevated relative volume and strong candle close conviction to filter out bull/bear traps,
              mapped alongside Buy/Sell-Side Liquidity Pools, Demand/Supply Order Blocks, and a 1–10 Volatility Rating.
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-2 border-t border-[#2A2E39] bg-[#151924] flex justify-end">
          <button
            onClick={onClose}
            className="px-3 py-1 bg-[#2A2E39] hover:bg-[#2b3348] text-white text-[10.5px] font-mono rounded transition-colors cursor-pointer"
          >
            Close Rules
          </button>
        </div>
      </div>
    </div>
  );
};
