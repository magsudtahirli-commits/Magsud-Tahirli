# Signal-only update

- Removed Market Order / Limit Order selection and limit-price inputs from the technical screener.
- Technical and combined screener requests now explicitly include all signals without order-type filtering.
- Removed order type and execution instructions from screener result tables and CSV exports.
- Analyzer and combined analyzer now show the signal rather than an order execution instruction.
- Legacy execution calculations remain internal for compatibility; they are not shown as order recommendations.

## Accuracy validation

A 95% hit rate cannot be guaranteed by code edits alone. It requires a defined market universe, timeframe, holding horizon and outcome definition, followed by a sufficiently large out-of-sample forward test including transaction costs and slippage. No unverified 95% accuracy claim is displayed.
