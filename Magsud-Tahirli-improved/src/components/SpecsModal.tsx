import React from 'react';
import { X, ShieldCheck, Zap } from 'lucide-react';

interface SpecsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SpecsModal: React.FC<SpecsModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md">
      <div className="w-full max-w-xl bg-[#0d1118] border border-white/[0.1] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07] bg-[#0a0d14]">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-cyan-400" />
            <h3 className="text-sm font-semibold text-white tracking-tight">
              Maqsud Trading AI · Engine Rules &amp; Scoring
            </h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close engine rules"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.07] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 overflow-y-auto space-y-5 text-xs text-slate-300">
          {/* Signal Score Classification */}
          <div className="space-y-2.5">
            <h4 className="text-xs font-semibold text-cyan-300">
              Signal Classification, Probability Calibration &amp; False-Signal Gate
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="p-3 rounded-xl bg-emerald-500/[0.07] border border-emerald-400/20 text-emerald-200">
                <strong className="block text-emerald-300 mb-1">Score ≥ 3 + Aligned: Strong Buy</strong>
                <span className="text-slate-300 leading-relaxed block">
                  Validated by False-Signal Filter, 9-state Regime Engine, and non-chasing entry check.
                </span>
              </div>
              <div className="p-3 rounded-xl bg-cyan-500/[0.06] border border-cyan-400/20 text-cyan-200">
                <strong className="block text-cyan-300 mb-1">Buy / Sell / No Trade Probabilities</strong>
                <span className="text-slate-300 leading-relaxed block">
                  Empirically calibrated from chronological Purged + Embargoed Walk-Forward ML.
                </span>
              </div>
              <div className="p-3 rounded-xl bg-rose-500/[0.07] border border-rose-400/20 text-rose-200">
                <strong className="block text-rose-300 mb-1">Score ≤ -3 + Aligned: Strong Sell</strong>
                <span className="text-slate-300 leading-relaxed block">
                  Requires clean MTF agreement (or validated ChoCH reversal) &amp; favorable cost-adjusted edge.
                </span>
              </div>
              <div className="p-3 rounded-xl bg-amber-500/[0.06] border border-amber-400/20 text-amber-200">
                <strong className="block text-amber-300 mb-1">Neutral / Wait</strong>
                <span className="text-slate-300 leading-relaxed block">
                  Enforced automatically on overextended entries, low-volume breakouts, fakeouts, or chop.
                </span>
              </div>
            </div>
          </div>

          {/* Technical Indicators & Multi-Factor Architecture */}
          <div className="pt-4 border-t border-white/[0.07] space-y-2">
            <h4 className="text-xs font-semibold text-cyan-300">
              Quantitative Architecture
            </h4>
            <div className="divide-y divide-white/[0.06] text-xs">
              <div className="flex justify-between py-2 gap-3">
                <span className="text-slate-300">10 Orthogonal Features (Zero EMA double-counting, strict causal slicing)</span>
                <strong className="text-emerald-400 shrink-0 font-medium">Zero Leakage</strong>
              </div>
              <div className="flex justify-between py-2 gap-3">
                <span className="text-slate-300">Walk-Forward ML Ensemble: L2 Logistic + Boosted Stumps + Brier Gap</span>
                <strong className="text-cyan-400 shrink-0 font-medium">Purged + Embargoed</strong>
              </div>
              <div className="flex justify-between py-2 gap-3">
                <span className="text-slate-300">9 Market Regimes (Trend, Range, Squeeze, Expansion, Volatility, Reversal)</span>
                <strong className="text-emerald-400 shrink-0 font-medium">Dynamic Weights</strong>
              </div>
              <div className="flex justify-between py-2 gap-3">
                <span className="text-slate-300">Market Structure: HH/HL, BOS, ChoCH, Liquidity Sweeps, Order Blocks</span>
                <strong className="text-cyan-400 shrink-0 font-medium">Causal Pivots</strong>
              </div>
              <div className="flex justify-between py-2 gap-3">
                <span className="text-slate-300">Indicators: EMA, SMA, Supertrend, VWAP, RSI, StochRSI, MACD, ROC, ADX, ATR, BB, Keltner, TTM, OBV, Donchian, Fib, VP</span>
                <strong className="text-emerald-400 shrink-0 font-medium">MTF (1m–1d)</strong>
              </div>
            </div>
          </div>

          {/* Price Action & Pattern Recognition */}
          <div className="pt-4 border-t border-white/[0.07] space-y-1.5">
            <h4 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>Price Action, Volume-Verified Breakouts &amp; Liquidity Zones</span>
            </h4>
            <p className="text-xs text-slate-400 leading-relaxed">
              Detects Double Top/Bottom, Head &amp; Shoulders, Triangles, Rising/Falling Wedges,
              Bull/Bear Flags, Cup &amp; Handle, Inside-Bar Coils, and 18 Candlestick Patterns.
            </p>
            <p className="text-xs text-slate-400 leading-relaxed">
              Breakouts require elevated relative volume and strong candle close conviction to filter traps,
              mapped alongside Buy/Sell-Side Liquidity Pools, Demand/Supply Order Blocks, and a 1–10 Volatility Rating.
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-white/[0.07] bg-[#0a0d14] flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-white/[0.08] hover:bg-white/[0.14] text-white text-xs font-medium rounded-lg transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
