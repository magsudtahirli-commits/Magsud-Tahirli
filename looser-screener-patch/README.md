# Opportunity-oriented screener patch

## What changed

This patch makes Standard mode less restrictive without turning off the hard safety checks. In `src/engine/falseSignalFilter.ts`, the following are now warnings rather than hard blocks in Standard mode:

- Strong momentum contradictions (can occur during legitimate reversals)
- High-volatility equity BUY traps
- Overextended BUY/SELL entries

These still appear in the false-signal report/warnings so users can judge the risk. Sniper mode remains strict.

The following remain hard blocks: invalid/unreliable market data, invalid calculations, failed bullish breakouts, failed bearish breakdowns, falling knives, and extreme volatility dislocations.

The accompanying `src/engine/indicators.test.ts` updates the expected behavior for overextended setups.

## Install

Replace your existing `src/engine/falseSignalFilter.ts` with the file in this ZIP. If you keep the project's tests, also replace `src/engine/indicators.test.ts`. Do not replace the other files. Restart the app and run the screener in Standard mode. The default screener UI in this project already uses Standard mode.

## Important

This increases opportunity coverage; it does not guarantee higher win rate. Compare forward-tested signal accuracy, trade count, expectancy, and drawdown before relying on the added signals.
