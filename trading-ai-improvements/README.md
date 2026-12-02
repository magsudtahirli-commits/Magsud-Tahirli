# Trading AI logic improvements

This is a targeted replacement patch for the uploaded project. Copy the `src/` folder contents into the same paths in your project and allow the files to overwrite the existing versions.

## Files included

- `src/engine/mlPredictor.ts`
  - Adds a separate out-of-sample measurement for actionable BUY/SELL calls.
  - Neutral outcomes count as misses for this actionable-call metric, preventing the metric from being inflated by evaluating only non-neutral outcomes.
  - Reports actionable-call coverage and sample count alongside accuracy.
  - Gives confirmed volume pressure, MACD/contextual RSI momentum, and EMA/VWAP trend context a modestly higher starting heuristic weight. Volume still has no directional vote when real volume data is unavailable, and a raw volume spike is not treated as bullish by itself.
- `src/types/market.ts`
  - Adds typed fields for actionable OOS accuracy, coverage, and count.
- `src/engine/screenerEngine.ts`
  - Carries the new validation metrics into screener rows.
- `src/components/AnalyzerView.tsx`
  - Displays actionable OOS hit rate, number of calls, and coverage in the analyzer.

## Validation

The four changed TypeScript/TSX files passed TypeScript transpilation syntax checks. A full project typecheck/build could not be run in this environment because the uploaded project has no installed `node_modules` (the configured `vite/client` type package is missing).

## Important accuracy note

These changes improve measurement and feature weighting; they do not establish 90% accuracy or guarantee profitable signals. `OOS Accuracy` remains conditional directional accuracy. `Actionable OOS Hit Rate` counts neutral outcomes as misses among model calls, and its sample count/coverage must be considered together. Neither metric is a verified live-trading win rate. Validate on a sufficiently large, untouched forward dataset with realistic spreads, slippage, fees, delisted assets, and no look-ahead leakage before relying on it.

The broader architecture discussed separately—independently trained move-size forecasts, probability calibration validated on chronological holdouts, and a larger multi-regime forward-evaluation program—is not fully implemented by this focused patch.
