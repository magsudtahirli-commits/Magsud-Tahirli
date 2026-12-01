#!/usr/bin/env python3
"""
Apply the Magsud-Tahirli prediction/evaluation improvements.

Run from the root of a freshly downloaded/cloned repository:
    python apply_improvements.py

This script intentionally makes small, targeted changes and refuses to overwrite
files whose expected source snippets are not present.
"""
from pathlib import Path

ROOT = Path.cwd()

def replace_once(path: str, old: str, new: str, description: str) -> None:
    file_path = ROOT / path
    if not file_path.is_file():
        raise FileNotFoundError(f"Required source file not found: {path}")
    source = file_path.read_text(encoding="utf-8")
    count = source.count(old)
    if count != 1:
        raise RuntimeError(
            f"Could not safely apply '{description}' to {path}: "
            f"expected exactly 1 matching block, found {count}. "
            "Your repository version may differ; no automatic fuzzy edit was made."
        )
    file_path.write_text(source.replace(old, new, 1), encoding="utf-8")
    print(f"Updated {path}: {description}")

def main() -> None:
    # Forward outcome evaluation: for multi-day/swing predictions, enter at the
    # first available future candle's open, not at the signal candle's close.
    replace_once(
        "src/engine/timeTravel.ts",
        """  if (afterBars.length === 0 || !(effectiveEntryPrice > 0)) return null;

  let maxHigh = -Infinity;""",
        """  if (afterBars.length === 0) return null;

  // For forward/swing evaluation, use the first future bar's OPEN as the
  // executable entry proxy. Using the signal-time close would give the
  // backtest an entry price that may no longer be available after the signal.
  // Same-day stock evaluation already sets effectiveEntryPrice to the RTH open.
  if (!isSameDayStocks) {
    const nextOpen = afterBars[0].open;
    if (!Number.isFinite(nextOpen) || nextOpen <= 0) return null;
    effectiveEntryPrice = nextOpen;
  }
  if (!(effectiveEntryPrice > 0)) return null;

  let maxHigh = -Infinity;""",
        "use next future candle open for swing/forward evaluation",
    )

    # Do not make signal generation stricter. Only make the optimizer less
    # willing to replace the baseline on a tiny sample.
    replace_once(
        "src/engine/backtester.ts",
        """const MIN_OPT_TRADES_IN_SAMPLE = 3;
/** Minimum out-of-sample trades before a tuned config may replace the baseline. */
const MIN_OOS_TRADES_TO_ADOPT = 3;""",
        """const MIN_OPT_TRADES_IN_SAMPLE = 8;
/** Minimum out-of-sample trades before a tuned config may replace the baseline.
 * This affects parameter adoption only; it does not block or reduce live signals.
 */
const MIN_OOS_TRADES_TO_ADOPT = 8;""",
        "require more evidence before adopting optimized backtest parameters",
    )

    print("\\nImprovements applied.")
    print("No live signal thresholds, score cutoffs, or false-signal rejection rules were tightened.")
    print("Next: run the project's existing typecheck, tests, and forward-evaluation script.")

if __name__ == "__main__":
    main()
