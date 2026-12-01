# Risk-management improvements

This update focuses on limiting account damage without tightening the signal-generation thresholds.

## Changes
- Structural stop-loss distance caps are reduced: swing trades 6%, normal day trades 4%, and high-volatility day trades 8%. ATR and market-structure placement remain in use, so these are upper bounds rather than fixed stop distances.
- Backtest equity now uses a 0.5% account risk budget per trade. Position exposure is calculated from the stop distance and capped at 1x account equity. This prevents the previous backtest from treating every raw price move as if the entire account were fully invested.
- The final backtest candle now checks stop-loss and take-profit levels before marking an open position to market. If both levels are touched in the same candle, the stop is assumed first.
- Signal scoring, confidence thresholds, and precision qualification rules were intentionally not tightened.

## Important interpretation
Trade-level return, win rate, and profit factor remain based on each trade's net instrument return after estimated transaction costs. Strategy return and drawdown use the risk-sized account-equity curve. These are different measurements and should not be confused.

A stop-loss is not a guaranteed maximum loss: price gaps, liquidity, and execution slippage can produce larger losses. The 0.5% setting is a backtest sizing assumption, not an instruction to place live trades at that risk. Validate on unseen periods and paper trade before relying on results.
