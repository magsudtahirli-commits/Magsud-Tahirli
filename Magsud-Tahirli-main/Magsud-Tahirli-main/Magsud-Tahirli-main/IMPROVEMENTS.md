# Magsud-Tahirli — Improved Project

This is the **complete project ZIP**, with the original project files retained and the following focused changes applied.

## Changes made

1. **More realistic historical swing-trade entries** (`src/engine/timeTravel.ts`)
   - For non-same-day evaluations, the entry is now the first eligible future candle's open.
   - This avoids assuming a fill at the signal-time close when the next tradable candle may gap.
   - Same-day stock evaluations retain their existing regular-session open logic.

2. **More reliable optimizer adoption** (`src/engine/backtester.ts`)
   - Increased the minimum in-sample trades required for an optimization candidate from 3 to 8.
   - Increased the minimum out-of-sample trades required before adopting a tuned configuration from 3 to 8.
   - These thresholds affect whether the backtester adopts a tuned configuration. They do **not** raise live BUY/SELL signal thresholds or add stricter live filters.

3. **Regression test** (`src/engine/timeTravel.test.ts`)
   - Added a gap-up example verifying that the swing evaluation uses the next candle open rather than the earlier signal price.

## Important limitations

- No software change can guarantee 95% accuracy or profitable trades.
- The ML model's projected-move logic has not been fully redesigned in this update; it needs a separate return-magnitude training/evaluation change and out-of-sample validation.
- I attempted to install dependencies to run the project's TypeScript build/tests, but the install did not complete in this environment. Therefore the changes are not represented as build-verified. Run the checks below locally.

## Run locally

```bash
npm install
npm run lint
npm run build
```

The project has no dedicated test script in `package.json`. If using the included tests, run them with the project's TypeScript test runner setup (for example, `tsx --test src/engine/timeTravel.test.ts`) after dependencies are installed.

## What was deliberately not changed

- No higher live signal score threshold.
- No extra live BUY/SELL rejection rules.
- No removal of existing indicators or signal types.
