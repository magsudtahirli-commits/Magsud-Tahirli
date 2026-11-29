# Trading AI logic improvements

This update focuses on correcting forecast semantics and making the existing regime weighting more explicit. It does not claim a higher live win rate or a verified improvement in out-of-sample trading returns.

## What changed

1. **Minimum Gain now uses the calibrated forecast only.** `passesMinimumProjectedMove` checks `probabilities.expectedMovePct`, requires a positive finite value, and requires the forecast direction to agree with the BUY/SELL signal. TP1 and TP2 cannot qualify a symbol.
2. **Removed premature structural-target rejection.** The indicator pipeline no longer rejects a candidate using TP1/TP2 before the walk-forward model has generated its forecast. The minimum is applied after the full evaluation, including on cached evaluations, through the shared precision filter.
3. **Removed the TP1 forecast cap.** The calibrated expected move is no longer clipped to the structural TP1 distance. TP levels remain separate execution references.
4. **Analyzer/screener projection parity.** Both views use the calibrated expected move for the headline. They pass the model's predicted direction too; if the forecast is missing or conflicts with the signal, the headline is neutral rather than presenting a misleading directional number.
5. **Regime weighting uses the requested baseline allocations.** The six category weights are normalized and compared with the neutral baseline (structure 21%, momentum 18.5%, volume 18.25%, trend 15.5%, MTF 13.75%, mean reversion 13%). Regime multipliers are bounded to 0.65–1.45 so no category can dominate by itself.
6. **Screener ranking includes a bounded forecast-quality term.** It gives modest ranking credit to a positive, finite, direction-aligned, cost-adjusted forecast; invalid or conflicting forecasts get no such credit.
7. **Regression tests added/updated** for threshold boundaries, direction disagreement, missing forecasts, display semantics, and baseline/regime weight behavior.

## Modified files

- `src/engine/precisionFilter.ts`
- `src/engine/orderExecution.ts`
- `src/engine/indicators.ts`
- `src/engine/regimeWeighting.ts` (new)
- `src/engine/screenerEngine.ts`
- `src/components/AnalyzerView.tsx`
- `src/components/ScreenerView.tsx`
- `src/engine/orderExecution.test.ts`
- `src/engine/regimeWeighting.test.ts`

## Verification performed

- 16 focused Node tests passed after transpiling the TypeScript test files: 16 passed, 0 failed.
- TypeScript syntax transpilation completed for 40 `.ts`/`.tsx` files with 0 syntax diagnostics.
- Targeted TypeScript type-check passed for `market.ts`, `regimeWeighting.ts`, `precisionFilter.ts`, and `orderExecution.ts`.
- A full application type-check/build was **not** completed: dependencies were not installed in the environment (`vite/client` types were unavailable), and dependency installation did not complete.

## Important limitations

- This patch does not implement learned, per-indicator historical predictive-value weights. The regime weights are bounded regime priors; they are not fitted from an indicator-by-indicator walk-forward study.
- No new historical OOS benchmark was run, so there is no evidence yet that live or OOS accuracy increased.
- The expected-move model still depends on the existing causal volatility/forward-return calibration and ML probability model. Its quality must be measured by horizon-specific walk-forward error, directional calibration, and target-hit rates before treating any displayed probability as a proven edge.
