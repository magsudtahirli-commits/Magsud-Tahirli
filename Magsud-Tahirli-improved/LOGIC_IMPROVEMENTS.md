# Logic improvements included in this update

This update focuses on finding more valid directional opportunities while keeping the ranking and forecast outputs interpretable. It does not promise a fixed win rate or 95% accuracy.

## What changed

- **Broader directional scan:** the Screener and Combined Screener now start on `ALL DIRECTIONAL (BUY + SELL)`, rather than scanning BUY-only or filling the list with NEUTRAL/WAIT rows. The separate `ALL signals` option remains available when neutral rows are wanted. The Combined Screener export and watchlist notifications no longer add market/limit order instructions; they report the technical signal.
- **Less brittle screening:** the standard score floor was reduced in both standard and combined screening and is no longer tied to ranking bonuses. Strong-only presets remain more selective. Evidence adjustments now sort candidates rather than acting as extra eligibility gates.
- **Evidence-weighted model inputs:** trend/VWAP, MACD and contextual RSI momentum, and real volume pressure receive more influence. Correlated directional-indicator and derived inputs are discounted to reduce double-counting. Volume is only directionally informative when real volume data is available; a volume spike alone is not treated as bullish or bearish.
- **Contextual RSI treatment:** oversold readings can support bullish mean reversion and overbought readings can support bearish mean reversion, while MACD and acceleration retain the main momentum contribution.
- **Projected-move fallback:** when the ML classifier abstains, the UI can show a separate cost-adjusted volatility/horizon estimate for a non-neutral technical signal. The estimate is explicitly labeled as volatility-based, and it does not masquerade as ML expected return. If the net baseline is zero after costs, the app shows 0.0% instead of falling back to a gross TP. Neutral/WAIT remains flat.
- **Less reliance on tiny backtests:** the stock swing quality gate now requires a larger historical sample before it can hard-reject or boost a signal. A handful of trades is not treated as reliable evidence.
- **Broader Standard screener qualification:** Standard scans now surface developing BUY/SELL bias setups with lower directional score floors, a wider EMA200/ATR range, more tolerant volatility and ADX gates, and exceptions for local breakout/structure/reversal evidence when the broad market regime disagrees. Strong-only presets and Sniper mode keep their tighter qualification rules.
- **ML as confirmation, not an early veto:** in Standard screener mode, the ML ensemble now needs a substantially stronger NO TRADE probability or a more accurate and decisive opposing forecast before it can turn a technical signal into WAIT. Analyzer and Sniper behavior remain unchanged.
- **RSI reversal opportunities:** RSI oversold readings near 30 can qualify as early bullish setups when supported by a rising RSI, bullish candle/divergence, demand-zone support or a bullish liquidity sweep. RSI overbought readings near 80 can support early bearish setups when the RSI rolls over or bearish price/structure confirmation appears. An extreme RSI reading alone does not force a trade.
- **Fewer false-positive traps:** Standard scans no longer reject every oversold stock as a falling knife or every high-volatility breakout as a trap. Those blocks now require stronger evidence of continued downside or an unconfirmed/weak high-volatility move. Severe data-integrity, failed-breakout and extreme-extension protections remain.

## Validation and limitations

- The updated TypeScript engine files passed TypeScript transpilation/syntax checks.
- The projected-move behavior was exercised with focused runtime assertions for SELL fallback, NEUTRAL/WAIT behavior, ML forecast priority, and a zero-net-move case.
- The full project type-check and test suite could not be run in this environment: the uploaded project has no installed dependencies, and the type-check stops at the missing `vite/client` type package. A complete dependency-backed build/test is still required.
- No new backtest or forward-test performance figures are claimed. A 95% accuracy target cannot be guaranteed by code changes alone. Evaluate on untouched, chronological out-of-sample data with realistic fees/slippage and report hit rate, precision, coverage, expectancy, profit factor, drawdown, and calibration by market/timeframe/horizon before using signals live.
