# Signal quality update

## What changed
- Standard scans use a softer minimum score; strong-only scans also have a lower score floor. This broadens discovery without disabling the selected signal-direction filter.
- Ranking gives additional weight to agreement between predicted direction, MACD histogram, VWAP, and relative volume. These are ranking adjustments only; they do not silently remove candidates.
- Heuristic feature weighting gives greater influence to MACD/contextual RSI momentum and confirmed real-volume pressure, while reducing the correlated ADX/DI and derived-edge contribution to limit double counting.
- Borderline ML probability distributions are less likely to be forced into `NO TRADE`; weak directional calls still rank lower when probability separation is weak or no-trade probability dominates.

## Accuracy measurement
No code change can guarantee 95% predictive accuracy. Walk-forward accuracy is a historical estimate, not a guarantee of future results. Validate on untouched forward periods, include fees/slippage, and track directional hit rate, precision, recall, Brier score, and expectancy separately. Do not tune against the same period used for final evaluation.

## Scope
No market-order or limit-order UI was reintroduced. Changes are limited to signal scoring, screening breadth, and model feature weighting.
