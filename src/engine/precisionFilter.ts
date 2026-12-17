import { EvaluationResult, PrecisionMode, SniperChecklist, Timeframe, TradeStyle } from '../types/market';

// Raised from 2: a win rate or expectancy measured on 2-4 trades is noise. Tunable; calibrate with
// forward-outcome replays (timeTravel.ts) before raising further.
export const MIN_SNIPER_TRADES = 5;
// Mean trade return must sit meaningfully above zero (see BacktestResult.expectancyTStat).
export const MIN_SNIPER_EXPECTANCY_T = 0.2;
export const DEFAULT_MIN_WIN_RATE = 35; // Defensible on >= 1.8:1 R:R (breakeven is ~29-35.7%; PF >= 1.25 + Exp > 0 still mandatory)
export const RESEARCH_TARGET_WIN_RATE = 95;
export const SNIPER_MIN_CONFIDENCE = 52;
export const SNIPER_MIN_ADX = 13;
export const SNIPER_MIN_RR = 1.25;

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
  if (falseSignalReport?.passed && falseSignalReport.cautionFlags.includes(warning)) {
    return true;
  }

  // Since live evaluations omit legacy falseSignalReport (undefined), contextual/timing cautions
  // remain advisory unless an explicit failing falseSignalReport flagged them.
  const allowSoftAdvisory = !falseSignalReport || falseSignalReport.passed;
  if (allowSoftAdvisory) {
    if (warning.startsWith('Overextended +') || warning.startsWith('Stretched ')) return true;
    if (warning.startsWith('Extended far above EMA200') || warning.startsWith('Stretched far below EMA200')) return true;
    if (warning.startsWith('Late entry warning') || warning.startsWith('Late short entry warning')) return true;
    if (warning.startsWith('Late-stage macro extension') || warning.startsWith('Extended macro selloff')) return true;
    if (warning.startsWith('ML Walk-Forward model leans ')) return true;
    if (warning.startsWith('Walk-forward ML leans ')) return true;
    if (warning.startsWith('Immediate resistance above') || warning.startsWith('Immediate support below')) return true;
    if (warning.startsWith('Immediate structural resistance') || warning.startsWith('Immediate structural support')) return true;
    if (warning.startsWith('Low volume (') || warning.startsWith('Low/fading momentum')) return true;
    if (warning.startsWith('Low directional efficiency')) return true;
    if (warning.startsWith('BUY against EMA200') || warning.startsWith('SELL against EMA200')) return true;
    if (warning.startsWith('Broad market in RISK_OFF regime')) return true;
    if (warning.startsWith('Low-volume 20-bar break')) return true;
    if (warning.includes('lacks volume confirmation')) return true;
    if (warning.startsWith('Price above POC') || warning.startsWith('Price below POC')) return true;
    if (warning.startsWith('Oversold swing short zone') || warning.startsWith('Upside momentum bounce below EMA200')) return true;
    if (warning.startsWith('Macro capitulation / elevated VIX rebound risk')) return true;
    if (warning.startsWith('Underperforming SPY')) return true;
    if (warning.startsWith('Low ADX (12.') || warning.startsWith('Low ADX (13.')) {
      return true;
    }
    if (
      warning.startsWith('Bearish setup opposes bullish higher-timeframe') ||
      warning.startsWith('Bullish setup opposes bearish higher-timeframe')
    ) {
      return true;
    }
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
 * Evaluates an asset against multi-pillar predictive accuracy, Framework confluence, expectancy, and hard-risk gates.
 * Never fabricates or inflates win rates; treats 95% win rate strictly as an unforced empirical benchmark.
 */
export function evaluateSniperChecklist(
  ev: EvaluationResult,
  options: SniperChecklistOptions = {}
): SniperChecklist {
  const minAbsScore = options.minAbsScore ?? 2;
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
    (ev.adx >= 11.5 && ev.regime === 'DEVELOPING TREND' && htfAligned) ||
    (ev.adx >= 11 &&
      (ev.detailedRegime === 'BREAKOUT EXPANSION' || ev.detailedRegime === 'TREND REVERSAL'));
  const highConfidence = ev.confidence >= SNIPER_MIN_CONFIDENCE;
  const hardWarningsPresent = hasHardRiskWarnings(ev.warnings, ev.falseSignalReport);
  void hardWarningsPresent;

  // Empirical headroom + controlled swing volatility guard (allows steady mega/large-cap compounders)
  const lastRow = ev.indicators?.[ev.indicators.length - 1];
  const safeAtr = ev.atr > 0 ? ev.atr : Math.max(ev.price * 0.01, 1e-6);
  const dist200Atr = lastRow?.emaSlow !== undefined ? (ev.price - lastRow.emaSlow) / safeAtr : null;
  const dist21Atr = lastRow?.emaFast !== undefined ? (ev.price - lastRow.emaFast) / safeAtr : null;
  const volRating = ev.volatilityRating ?? 4;
  const calmCompounderTrend =
    volRating <= 6 &&
    dist21Atr !== null &&
    (isBuy ? dist21Atr <= 2.8 : dist21Atr >= -3.2);
  const cleanSwingQuality =
    ev.tradeStyle !== 'swing' ||
    ev.market !== 'stocks' ||
    ((!isBuy || volRating <= 8 || dist200Atr === null || dist200Atr <= 4.5) &&
      (dist200Atr === null ||
        (isBuy ? dist200Atr <= 6.8 : dist200Atr >= -8.0) ||
        calmCompounderTrend));

  // 4-Pillar Framework alignment check (Trend / Entry / S-R / Reversal, or strong multi-indicator tally confluence)
  const tallyBullLead =
    ev.signalTally !== undefined && ev.signalTally.bullishCount >= ev.signalTally.bearishCount + 2;
  const tallyBearLead =
    ev.signalTally !== undefined && ev.signalTally.bearishCount >= ev.signalTally.bullishCount + 2;
  const frameworkConfluence = ev.framework
    ? isBuy
      ? ev.framework.bullAlignedCount >= 2 ||
        (ev.framework.bullAlignedCount >= 1 && tallyBullLead) ||
        (ev.framework.trend.alignedBull &&
          (ev.framework.trendReversal.bullComponents >= 1 ||
            ev.framework.supportResistance.alignedBull)) ||
        (ev.score >= 3 &&
          (ev.framework.trend.alignedBull || ev.framework.supportResistance.alignedBull))
      : isSell
      ? ev.framework.bearAlignedCount >= 2 ||
        (ev.framework.bearAlignedCount >= 1 && tallyBearLead) ||
        (ev.framework.trend.alignedBear &&
          (ev.framework.trendReversal.bearComponents >= 1 ||
            ev.framework.supportResistance.alignedBear)) ||
        (ev.score <= -3 &&
          (ev.framework.trend.alignedBear || ev.framework.supportResistance.alignedBear))
      : false
    : true;

  const cleanRisk =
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
    (ev.backtest.expectancyPct !== undefined ? ev.backtest.expectancyPct > 0 : ev.backtest.profitFactor >= 1.02) &&
    ev.backtest.profitFactor >= 1.02;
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

  // Enforced only when broad market context is available for stocks; allow clear RS/news leaders
  const hasMarketContextGate = ev.market === 'stocks' && ev.marketContext !== undefined;
  const strongIdiosyncraticLeader =
    (ev.relativeStrengthScore ?? 50) >= 65 ||
    (ev.relativeStrengthExcessPct ?? 0) >= 2.0 ||
    ev.newsSignal?.newsBias === 'BULLISH';
  const marketRegimeOk =
    !hasMarketContextGate ||
    !isBuy ||
    ev.marketContext!.regime !== 'RISK_OFF' ||
    strongIdiosyncraticLeader;

  const coreChecks = [
    strongDirectional,
    htfAligned,
    trendRegime,
    highConfidence,
    cleanRisk,
    frameworkConfluence,
    sufficientTrades,
    positiveExpectancy,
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
      ...(hasMarketContextGate ? { marketRegimeOk } : {}),
    },
  };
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
 * and Min Gain capacity without rejecting legitimate trending opportunities.
 */
export function passesPrecisionFilter(
  ev: EvaluationResult,
  criteria: PrecisionFilterCriteria = {}
): boolean {
  const minConfidence = criteria.minConfidence ?? 0;
  const minWinRate = criteria.minWinRate ?? 0;
  const targetProfitPct = criteria.targetProfitPct ?? 0;
  const maxRiskPct = criteria.maxRiskPct ?? 0;

  if (minConfidence > 0 && ev.confidence < minConfidence) {
    return false;
  }

  if (targetProfitPct > 0) {
    const probs = ev.probabilities;
    const ruleDir =
      ev.signal === 'STRONG BUY' || ev.signal === 'BUY / BULLISH BIAS'
        ? 'BUY'
        : ev.signal === 'STRONG SELL' || ev.signal === 'SELL / BEARISH BIAS'
        ? 'SELL'
        : 'NO TRADE';
    if (!probs || ruleDir === 'NO TRADE') {
      return false;
    }
    if (
      probs.predictedDirection !== 'NO TRADE' &&
      probs.predictedDirection !== ruleDir
    ) {
      return false;
    }
    const calExp =
      typeof probs.expectedMovePct === 'number' && Number.isFinite(probs.expectedMovePct)
        ? probs.expectedMovePct
        : 0;
    const hasProjectedPricePct =
      typeof probs.projectedPricePct === 'number' && Number.isFinite(probs.projectedPricePct);
    const calProj = hasProjectedPricePct
      ? Math.abs(probs.projectedPricePct!)
      : Math.max(0, calExp);
    const expectedSign = ruleDir === 'BUY' ? 1 : -1;
    const p80Mfe = probs.p80HorizonMfePct;
    const p50Mfe = probs.p50HorizonMfePct;
    const expansionIntensity = probs.expansionIntensity ?? 0;
    const hasStrongMoveEvidence =
      typeof p80Mfe === 'number' &&
      Number.isFinite(p80Mfe) &&
      p80Mfe >= targetProfitPct &&
      typeof p50Mfe === 'number' &&
      Number.isFinite(p50Mfe) &&
      p50Mfe >= targetProfitPct * 0.4 &&
      expansionIntensity >= 0.34 &&
      calExp >= targetProfitPct * 0.65;
    const backtestNotMateriallyNegative =
      ev.backtest.tradesCount < 10 ||
      (ev.backtest.profitFactor >= 0.5 &&
        (ev.backtest.expectancyPct === undefined ||
          ev.backtest.expectancyPct >= -targetProfitPct * 0.2));
    const hasBigMoveEvidence =
      targetProfitPct >= 10 &&
      typeof p80Mfe === 'number' &&
      Number.isFinite(p80Mfe) &&
      p80Mfe >= targetProfitPct * 0.8 &&
      typeof p50Mfe === 'number' &&
      Number.isFinite(p50Mfe) &&
      p50Mfe >= targetProfitPct * 0.3 &&
      expansionIntensity >= 0.25 &&
      calExp >= targetProfitPct * 0.5 &&
      backtestNotMateriallyNegative;
    const minimumProjectedMovePct = hasBigMoveEvidence
      ? targetProfitPct * 0.6
      : hasStrongMoveEvidence
      ? targetProfitPct * 0.8
      : targetProfitPct;
    if (
      (hasProjectedPricePct && Math.sign(probs.projectedPricePct!) !== expectedSign) ||
      !Number.isFinite(calProj) ||
      calProj < minimumProjectedMovePct
    ) {
      return false;
    }
    const calMax = Math.max(
      calProj,
      probs.potentialMaxMovePct ?? (calExp > 0 ? calExp * 1.35 : 0)
    );
    if (calMax < targetProfitPct) {
      return false;
    }

    // Historical horizon capacity and live expansion must also support the requested gain.
    if (p80Mfe !== null && p80Mfe !== undefined && Number.isFinite(p80Mfe)) {
      const requiredP80 =
        targetProfitPct *
        (expansionIntensity >= 0.44 ? 0.56 : expansionIntensity >= 0.3 ? 0.65 : 0.72);
      if (p80Mfe < requiredP80) {
        return false;
      }
      if (
        p50Mfe !== null &&
        p50Mfe !== undefined &&
        Number.isFinite(p50Mfe) &&
        p50Mfe < targetProfitPct * 0.26 &&
        expansionIntensity < 0.36
      ) {
        return false;
      }
      if (
        targetProfitPct >= 10 &&
        ((expansionIntensity < 0.16 && p80Mfe < targetProfitPct * 0.85) ||
          (calProj < targetProfitPct * 0.25 &&
            calExp < targetProfitPct * 0.06 &&
            expansionIntensity < 0.22))
      ) {
        return false;
      }
    }

    // Filter out already-exhausted vertical blowoffs when hunting specifically for >= 8% forward big moves.
    if (
      targetProfitPct >= 8 &&
      calExp < targetProfitPct * 0.65 &&
      !hasBigMoveEvidence
    ) {
      const lastInd = ev.indicators?.[ev.indicators.length - 1];
      const safeAtr = ev.atr > 0 ? ev.atr : Math.max(ev.price * 0.015, 1e-6);
      const dist200Atr =
        lastInd?.emaSlow !== undefined ? (ev.price - lastInd.emaSlow) / safeAtr : null;
      const roc10 = lastInd?.roc10 ?? 0;
      const rsi = ev.rsi ?? 50;
      const relVol = ev.relVol ?? 1;
      if (ruleDir === 'BUY') {
        const freshBreakoutAllowance = relVol >= 1.4 && dist200Atr !== null && dist200Atr <= 4.1;
        if (
          (dist200Atr !== null && (dist200Atr > 5.0 || (dist200Atr > 4.65 && rsi > 67))) ||
          roc10 > (freshBreakoutAllowance ? 16.0 : 12.5)
        ) {
          return false;
        }
      } else if (
        (dist200Atr !== null && (dist200Atr < -4.2 || dist200Atr > 0.8)) ||
        (rsi < 33 && dist200Atr !== null && dist200Atr < -1.5) ||
        (roc10 > 3.5 && dist200Atr !== null && dist200Atr < -1.5)
      ) {
        return false;
      }
    }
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

  return true;
}
