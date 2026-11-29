import { EvaluationResult, PrecisionMode, SniperChecklist, Timeframe, TradeStyle } from '../types/market';

// Raised from 2: a win rate or expectancy measured on 2-4 trades is noise. Tunable; calibrate with
// forward-outcome replays (timeTravel.ts) before raising further.
export const MIN_SNIPER_TRADES = 5;
// Mean trade return must sit at least this many standard errors above zero (see BacktestResult.expectancyTStat).
export const MIN_SNIPER_EXPECTANCY_T = 1.0;
export const DEFAULT_MIN_WIN_RATE = 35; // Defensible on >= 1.8:1 R:R (breakeven is ~29-35.7%; PF >= 1.25 + Exp > 0 still mandatory)
export const RESEARCH_TARGET_WIN_RATE = 95;
export const SNIPER_MIN_CONFIDENCE = 76;
export const SNIPER_MIN_ADX = 20;
export const SNIPER_MIN_RR = 1.8;

export interface ResolvedHoldHorizon {
  holdDays: number;
  timeframe: Timeframe;
  tradeStyle: TradeStyle;
  label: string;
  shortLabel: string;
}

/**
 * Translates a trader's desired holding duration in days (0 = Same Day intraday, 1-365 = multi-day swing)
 * into the appropriate OHLCV candle interval and Swing/Daytrade calibration.
 */
export function resolveHoldingDuration(rawDays: number): ResolvedHoldHorizon {
  const holdDays = Number.isFinite(rawDays) ? Math.max(0, Math.min(365, Math.round(rawDays))) : 14;
  if (holdDays === 0) {
    return {
      holdDays: 0,
      timeframe: '15m',
      tradeStyle: 'daytrade',
      label: 'Same Day (Intraday)',
      shortLabel: 'Same Day',
    };
  }
  if (holdDays <= 2) {
    return {
      holdDays,
      timeframe: '1h',
      tradeStyle: 'daytrade',
      label: `${holdDays} ${holdDays === 1 ? 'Day' : 'Days'} (Short-Term)`,
      shortLabel: `${holdDays}d Hold`,
    };
  }
  if (holdDays <= 7) {
    return {
      holdDays,
      timeframe: '4h',
      tradeStyle: 'swing',
      label: `${holdDays} Days (Swing)`,
      shortLabel: `${holdDays}d Hold`,
    };
  }
  return {
    holdDays,
    timeframe: '1d',
    tradeStyle: 'swing',
    label: `${holdDays} Days (Position)`,
    shortLabel: `${holdDays}d Hold`,
  };
}

export function isAdvisoryWarning(
  warning: string,
  falseSignalReport?: EvaluationResult['falseSignalReport']
): boolean {
  if (warning.startsWith('Elevated ML overfitting gap')) return true;
  if (warning.startsWith('Live candle still forming')) return true;
  if (warning === 'Broad market in risk-off regime') return true;
  if (falseSignalReport?.passed) {
    if (falseSignalReport.cautionFlags.includes(warning)) return true;
    if (warning.startsWith('Overextended +') || warning.startsWith('Stretched ')) return true;
    if (warning.startsWith('Extended far above EMA200') || warning.startsWith('Stretched far below EMA200')) return true;
    if (warning.startsWith('Late entry warning') || warning.startsWith('Late short entry warning')) return true;
    if (warning.startsWith('Late-stage macro extension') || warning.startsWith('Extended macro selloff')) return true;
    if (warning.startsWith('ML Walk-Forward model leans ')) return true;
  }
  return false;
}

export function hasHardRiskWarnings(
  warnings: string[],
  falseSignalReport?: EvaluationResult['falseSignalReport']
): boolean {
  return warnings.some((w) => !isAdvisoryWarning(w, falseSignalReport));
}

export interface SniperChecklistOptions {
  minWinRate?: number;
  minAbsScore?: number;
}

/**
 * Evaluates an asset against strict multi-pillar predictive accuracy, Framework confluence, expectancy, and false-signal gates.
 * Never fabricates or inflates win rates; treats 95% win rate strictly as an unforced empirical benchmark.
 */
export function evaluateSniperChecklist(
  ev: EvaluationResult,
  options: SniperChecklistOptions = {}
): SniperChecklist {
  const minAbsScore = options.minAbsScore ?? 3;
  const requiredWinRate = options.minWinRate ?? DEFAULT_MIN_WIN_RATE;

  const isBuy = ev.score > 0;
  const isSell = ev.score < 0;
  const strongDirectional =
    ev.signal !== 'NEUTRAL / WAIT' && Math.abs(ev.score) >= minAbsScore;
  const htfAligned =
    (ev.htfAligned && ev.htfBias !== 'NEUTRAL') ||
    Boolean(ev.mtf?.validatedReversalAllowed);
  const trendRegime =
    (ev.adx >= SNIPER_MIN_ADX && ev.regime !== 'CHOPPY / RANGE') ||
    (ev.adx >= 17 &&
      (ev.detailedRegime === 'BREAKOUT EXPANSION' || ev.detailedRegime === 'TREND REVERSAL'));
  const highConfidence = ev.confidence >= SNIPER_MIN_CONFIDENCE;
  const hardWarningsPresent = hasHardRiskWarnings(ev.warnings, ev.falseSignalReport);
  const falseSignalClear = ev.falseSignalReport ? ev.falseSignalReport.passed : !hardWarningsPresent;

  // Empirical headroom + controlled swing volatility guard (when row/regime metrics are present)
  const lastRow = ev.indicators?.[ev.indicators.length - 1];
  const safeAtr = ev.atr > 0 ? ev.atr : Math.max(ev.price * 0.01, 1e-6);
  const dist200Atr = lastRow?.emaSlow !== undefined ? (ev.price - lastRow.emaSlow) / safeAtr : null;
  const volRating = ev.volatilityRating ?? 4;
  const cleanSwingQuality =
    ev.tradeStyle !== 'swing' ||
    ev.market !== 'stocks' ||
    ((!isBuy || volRating <= 5) &&
      (dist200Atr === null || (isBuy ? dist200Atr <= 2.8 : dist200Atr >= -2.9)));

  // 4-Pillar Framework alignment check (Trend EMA+Donchian / Entry Fib+VP / S-R EMA200+RSI / Reversal MACD+Vol+Brk+Candle)
  const frameworkConfluence = ev.framework
    ? isBuy
      ? ev.framework.bullAlignedCount >= 2 &&
        (ev.framework.trend.alignedBull || ev.framework.trendReversal.bullComponents >= 2) &&
        ev.framework.supportResistance.scoreDelta >= 0
      : isSell
      ? ev.framework.bearAlignedCount >= 2 &&
        (ev.framework.trend.alignedBear || ev.framework.trendReversal.bearComponents >= 2) &&
        ev.framework.supportResistance.scoreDelta <= 0
      : false
    : true;

  const cleanRisk =
    falseSignalClear &&
    !hardWarningsPresent &&
    cleanSwingQuality &&
    (ev.riskReward ?? 0) >= SNIPER_MIN_RR;
  const sufficientTrades = ev.backtest.tradesCount >= MIN_SNIPER_TRADES;
  // Legacy/mock results without the statistic skip this check; real backtests always populate it.
  const edgeStatisticallyDistinct =
    ev.backtest.expectancyTStat === undefined || ev.backtest.expectancyTStat >= MIN_SNIPER_EXPECTANCY_T;
  const strictExpectancyOk =
    sufficientTrades &&
    edgeStatisticallyDistinct &&
    (ev.backtest.expectancyPct !== undefined ? ev.backtest.expectancyPct > 0 : ev.backtest.profitFactor >= 1.25) &&
    ev.backtest.profitFactor >= 1.25;
  // Small-sample path: allows a thinner PF when the other pillars strongly agree, but the backtest
  // must still be profitable. (Previously PF >= 0.45 and expectancy down to -2.5% could qualify,
  // i.e. a losing backtest could pass a gate described as "positive expectancy".)
  const emergingFrameworkBreakoutOk =
    sufficientTrades &&
    edgeStatisticallyDistinct &&
    ev.backtest.tradesCount < 10 &&
    ev.backtest.winRate < 85 &&
    frameworkConfluence &&
    strongDirectional &&
    htfAligned &&
    highConfidence &&
    ev.backtest.profitFactor >= 1.0 &&
    (ev.backtest.expectancyPct ?? 0) > 0;
  const positiveExpectancy = strictExpectancyOk || emergingFrameworkBreakoutOk;

  const historicalWinRateDefensible = sufficientTrades && ev.backtest.winRate >= requiredWinRate;
  const historicalWinRate85 = sufficientTrades && ev.backtest.winRate >= 85;
  const historicalWinRate95 = sufficientTrades && ev.backtest.winRate >= RESEARCH_TARGET_WIN_RATE;

  // Enforced only when broad market context is available for stocks
  const hasMarketContextGate = ev.market === 'stocks' && ev.marketContext !== undefined;
  const marketRegimeOk =
    !hasMarketContextGate || !isBuy || ev.marketContext!.regime !== 'RISK_OFF';

  const coreChecks = [
    strongDirectional,
    htfAligned,
    trendRegime,
    highConfidence,
    cleanRisk,
    frameworkConfluence,
    sufficientTrades,
    positiveExpectancy,
    falseSignalClear,
    ...(hasMarketContextGate ? [marketRegimeOk] : []),
  ];
  const sniperQualified = coreChecks.every(Boolean) && historicalWinRateDefensible;
  const qualified95 = sniperQualified && historicalWinRate95;

  const metCount = coreChecks.filter(Boolean).length;

  return {
    qualified95,
    sniperQualified,
    metCount,
    totalChecks: coreChecks.length,
    checks: {
      strongDirectional,
      htfAligned,
      trendRegime,
      highConfidence,
      cleanRisk,
      frameworkConfluence,
      historicalWinRate95,
      historicalWinRate85,
      sufficientTrades,
      positiveExpectancy,
      falseSignalClear,
      ...(hasMarketContextGate ? { marketRegimeOk } : {}),
    },
  };
}


/**
 * Minimum Gain is defined against the same calibrated, cost-adjusted expected move
 * shown in the analyzer and screener. Structural TP1/TP2 distances are execution
 * references, not forecasts, and must never qualify a candidate by themselves.
 */
export function passesMinimumProjectedMove(
  ev: Pick<EvaluationResult, 'signal' | 'probabilities'>,
  minimumPct: number
): boolean {
  if (!Number.isFinite(minimumPct) || minimumPct <= 0) return true;

  const forecast = ev.probabilities?.expectedMovePct;
  if (typeof forecast !== 'number' || !Number.isFinite(forecast) || forecast <= 0) return false;

  const expectedDirection = ev.signal === 'STRONG BUY' || ev.signal === 'BUY / BULLISH BIAS'
    ? 'BUY'
    : ev.signal === 'STRONG SELL' || ev.signal === 'SELL / BEARISH BIAS'
      ? 'SELL'
      : 'NO TRADE';

  if (expectedDirection === 'NO TRADE' || ev.probabilities?.predictedDirection !== expectedDirection) {
    return false;
  }

  // Compare the unrounded numeric forecast; display rounding cannot change eligibility.
  return forecast + Number.EPSILON >= minimumPct;
}

export interface PrecisionFilterCriteria {
  minConfidence?: number;
  minWinRate?: number;
  minAbsScore?: number;
  precisionMode?: PrecisionMode;
  targetProfitPct?: number;
  maxRiskPct?: number;
}

/**
 * Shared filter gate used by Screener scans.
 * Filters for statistically defensible positive expectancy, calibrated probability,
 * clean R:R >= 1.8, and zero false-signal blocks. Honors explicit minWinRate & minAbsScore overrides if provided.
 */
export function passesPrecisionFilter(
  ev: EvaluationResult,
  criteria: PrecisionFilterCriteria = {}
): boolean {
  const minConfidence = criteria.minConfidence ?? 0;
  const minWinRate = criteria.minWinRate ?? DEFAULT_MIN_WIN_RATE;
  const minAbsScore = criteria.minAbsScore ?? 3;
  const precisionMode = criteria.precisionMode ?? 'sniper';
  const targetProfitPct = criteria.targetProfitPct ?? 0;
  const maxRiskPct = criteria.maxRiskPct ?? 0;

  if (minConfidence > 0 && ev.confidence < minConfidence) {
    return false;
  }

  if (targetProfitPct > 0 && !passesMinimumProjectedMove(ev, targetProfitPct)) {
    return false;
  }

  if (maxRiskPct > 0) {
    if (
      ev.slPct === null ||
      !Number.isFinite(ev.slPct) ||
      ev.slPct <= 0 ||
      ev.slPct > maxRiskPct
    ) {
      return false;
    }
  }

  if (minWinRate > 0) {
    if (ev.backtest.tradesCount < MIN_SNIPER_TRADES) {
      return false;
    }
    if (ev.backtest.winRate < minWinRate) {
      return false;
    }
  }

  if (precisionMode === 'sniper') {
    const cl = evaluateSniperChecklist(ev, { minWinRate, minAbsScore });
    if (!cl.sniperQualified) {
      return false;
    }
  } else if (ev.falseSignalReport && !ev.falseSignalReport.passed && ev.signal !== 'NEUTRAL / WAIT') {
    return false;
  }

  return true;
}
