# Prediction Engine Revision

This revision targets the prediction and projected-move logic rather than only trade sizing.

## Changes

1. **Forecast horizon alignment**
   - The ML training labels now use the same bar horizon selected by the evaluation's hold-days/timeframe settings.
   - The purging gap expands with that horizon, so training rows whose forward labels overlap an out-of-sample fold are excluded.
   - ATR target/stop barriers scale with the square root of the selected horizon instead of using the same fixed 10-bar barrier for every timeframe.

2. **Directional expected-move estimate**
   - Absolute volatility is no longer treated as if it were a directional price forecast.
   - The volatility baseline is discounted by trade probability and directional advantage, with uncertain directional probabilities shrunk toward 50% and round-trip costs deducted.
   - With sufficient history, the forecast is blended with a recency-weighted estimate from the nearest historical feature states. Only historical outcomes whose full horizon ends before the purged training boundary are eligible.
   - The historical return estimate is winsorized and is ignored when the nearest states are too dissimilar.

3. **Probability/reliability handling**
   - The walk-forward three-class Brier score now reduces ML authority when probability quality is poor.
   - The displayed confidence is described as a model reliability score, not as a claimed empirical win probability, and is shrunk toward neutral when OOS probability error is poor.

4. **Projection validation output**
   - `scripts/forwardEval.ts` now reports average signed projected move, average realized directional return, and projected-move mean absolute error (MAE), alongside hit rate and returns.

## Validation

- Targeted TypeScript check passed for `mlPredictor.ts`, `indicators.ts`, `market.ts`, and `scripts/forwardEval.ts` using the globally available TypeScript compiler.
- The two new deterministic expected-move unit tests passed.
- A full app build/lint was not run because project dependencies are not installed in this environment (`vite/client` is unavailable).
- No new 10,000-trade or 95% accuracy claim is made. The forward-evaluation script must be run on real historical data and its projection MAE / hit rate reviewed before judging the improvement.
