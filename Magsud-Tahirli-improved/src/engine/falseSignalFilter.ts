import {
  DataIntegrityReport,
  FalseSignalReport,
  IndicatorRow,
  MarketContext,
  MarketStructureAnalysis,
  MarketType,
  MTFAnalysis,
  RegimeAnalysis,
  SetupType,
  SignalType,
  TradeStyle,
} from '../types/market';

const SCORE = {
  INITIAL: 76,
  MIN: 0,
  MAX: 100,
  CONFIRMED_PATTERN: 8,
  CONFIRMED_PATTERN_UNVERIFIED_VOLUME: 4,
  UNCONFIRMED_PATTERN: 18,
  OPTIMAL_PULLBACK: 12,
  BREAKOUT: 8,
  SEVERE_CONTRADICTION: 25,
  LOW_RISK_REWARD: 25,
  DATA_WARNING: 10,
  NEUTRAL_EDGE_PENALTY: 10,
  RR_UNAVAILABLE_PENALTY: 3,
  FAILED_BREAKOUT_CLOSE: 20,
  STRUCTURE_CONFLICT_PENALTY: 10,
  EXTENDED_ENTRY_PENALTY: 10,
  MACRO_CONFLICT_BIAS_PENALTY: 10,
} as const;

const COSTS: Record<MarketType, number> = {
  crypto: 0.24,
  forex: 0.06,
  stocks: 0.12,
};

// Costs are percentage points, not decimal fractions.
// 0.24 means 0.24%, or 24 basis points.

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const safeNumber = (
  value: unknown,
  fallback: number
): number => isFiniteNumber(value) ? value : fallback;

const round = (value: number, decimals = 3): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

/**
 * Round-trip cost in percentage points. For equities the flat 0.12% only holds for liquid names;
 * pass the average DAILY dollar volume (price x shares) to widen the estimate for thin stocks,
 * where spread + slippage dominate. Omitting it (or passing 0 / NaN) keeps the flat estimate.
 */
export function getRoundTripTransactionCostPct(
  market: MarketType,
  avgDailyDollarVolume?: number
): number {
  const base = COSTS[market] ?? COSTS.stocks;
  if (
    market !== 'stocks' ||
    typeof avgDailyDollarVolume !== 'number' ||
    !Number.isFinite(avgDailyDollarVolume) ||
    avgDailyDollarVolume <= 0
  ) {
    return base;
  }
  if (avgDailyDollarVolume >= 10_000_000) return base;
  if (avgDailyDollarVolume >= 2_000_000) return Math.max(base, 0.2);
  if (avgDailyDollarVolume >= 500_000) return Math.max(base, 0.4);
  return Math.max(base, 0.8);
}

export interface FalseSignalContext {
  signal: SignalType;
  row: IndicatorRow;
  prevRow: IndicatorRow;
  regime: RegimeAnalysis;
  structure: MarketStructureAnalysis;
  mtf: MTFAnalysis;
  dataIntegrity: DataIntegrityReport;
  market: MarketType;
  tradeStyle: TradeStyle;
  riskReward: number | null;
  tpPct: number | null;
  expectedMovePct: number; // expected net return after round-trip costs
  trendFeature: number;
  momentumFeature: number;
  volumeFeature: number;
  setupType?: SetupType;
  revBullHits?: number;
  revBearHits?: number;
  uptrendPullbackSetup?: boolean;
  bearBounceShortSetup?: boolean;
  marketContext?: MarketContext;
  /** Standard screener only: expose developing setups while retaining hard failure protections. */
  broadScreenerMode?: boolean;
}

/**
 * Standard Screener and single-ticker Analysis preserve directional rule setups
 * with explicit warning flags for non-critical edge/R:R/volume warnings, while
 * hard-blocking corrupt data, failed breakouts, high-volatility equity traps,
 * falling knives, extreme parabolic overextension, and severe contradictions.
 * Sniper mode enforces the complete false-signal report.
 */
export function hasCriticalFalseSignalRejection(
  report: Pick<FalseSignalReport, 'rejectionReasons'> | null | undefined
): boolean {
  if (!report) return false;
  const criticalReasons = [
    /^Unreliable market data\b/i,
    /^Invalid OHLC candle data$/i,
    /^Invalid trend, momentum, or volume feature$/i,
    /^Invalid ATR calculation$/i,
    /^Invalid risk\/reward calculation$/i,
    /^Strong (?:bearish|bullish) momentum contradicts/i,
    /^Failed bullish breakout:/i,
    /^Failed bearish breakdown:/i,
    /^High-volatility equity BUY trap\b/i,
    /^Falling knife:/i,
    /^Overextended (?:BUY|SELL)\b/i,
    /^Extreme volatility dislocation\b/i,
  ];
  return report.rejectionReasons.some((reason) => criticalReasons.some((pattern) => pattern.test(reason)));
}

export function evaluateFalseSignalFilter(
  ctx: FalseSignalContext
): FalseSignalReport {
  const {
    signal,
    row,
    regime,
    structure,
    mtf,
    dataIntegrity,
    market,
    tradeStyle,
    riskReward,
    expectedMovePct,
    trendFeature,
    momentumFeature,
    volumeFeature,
    setupType,
    revBullHits,
    revBearHits,
    uptrendPullbackSetup = false,
    bearBounceShortSetup = false,
    marketContext,
    broadScreenerMode = false,
  } = ctx;

  const isBuy =
    signal === 'STRONG BUY' ||
    signal === 'BUY / BULLISH BIAS';

  const isSell =
    signal === 'STRONG SELL' ||
    signal === 'SELL / BEARISH BIAS';

  const isNeutral = !isBuy && !isSell;

  const rejectionReasons: string[] = [];
  const cautionFlags: string[] = [];

  let entryQualityScore = SCORE.INITIAL;

  // Default reflects "no timing evidence matched yet".
  // NOTE: requires 'TIMING UNVERIFIED' to be part of the
  // entryTimingLabel union in types/market.ts.
  let entryTimingLabel: FalseSignalReport['entryTimingLabel'] =
    'TIMING UNVERIFIED';

  const estimatedRoundTripCostPct =
    getRoundTripTransactionCostPct(market);

  const validExpectedMove = isFiniteNumber(expectedMovePct)
    ? expectedMovePct
    : 0;

  // expectedMovePct is a net forecast from the ML layer: round-trip costs have
  // already been deducted there. Subtracting costs again here understated edge
  // and could reject otherwise viable setups for the wrong reason.
  const netEdgePct = round(validExpectedMove);

  const reject = (reason: string, penalty = 0) => {
    if (!rejectionReasons.includes(reason)) {
      rejectionReasons.push(reason);
    }
    entryQualityScore -= penalty;
  };

  const caution = (reason: string, penalty = 0) => {
    if (!cautionFlags.includes(reason)) {
      cautionFlags.push(reason);
    }
    entryQualityScore -= penalty;
  };

  const finish = (): FalseSignalReport => {
    const passed =
      rejectionReasons.length === 0 &&
      entryQualityScore >= 50;

    if (!passed) {
      entryTimingLabel = 'BLOCKED';
    }

    return {
      passed,
      entryQualityScore: clamp(
        Math.round(entryQualityScore),
        SCORE.MIN,
        SCORE.MAX
      ),
      entryTimingLabel,
      rejectionReasons,
      cautionFlags,
      estimatedRoundTripCostPct,
      netEdgePct,
    };
  };

  // --------------------------------------------------
  // 1. DATA INTEGRITY VALIDATION
  // --------------------------------------------------

  if (!dataIntegrity.isValid) {
    reject(
      `Unreliable market data (${
        dataIntegrity.issues[0] || 'integrity check failed'
      })`,
      SCORE.DATA_WARNING
    );
  }

  const price = row.close;

  const validOHLC =
    isFiniteNumber(row.open) &&
    isFiniteNumber(row.high) &&
    isFiniteNumber(row.low) &&
    isFiniteNumber(row.close) &&
    row.close > 0 &&
    row.high >= row.low &&
    row.high >= Math.max(row.open, row.close) &&
    row.low <= Math.min(row.open, row.close);

  if (!validOHLC) {
    reject('Invalid OHLC candle data', 30);
    return finish();
  }

  if (isNeutral) {
    reject(
      'No directional edge (NEUTRAL / WAIT)',
      SCORE.NEUTRAL_EDGE_PENALTY
    );
    return finish();
  }

  if (
    !isFiniteNumber(trendFeature) ||
    !isFiniteNumber(momentumFeature) ||
    !isFiniteNumber(volumeFeature)
  ) {
    reject('Invalid trend, momentum, or volume feature');
    return finish();
  }

  const rawAtr = row.atr;
  const atr = isFiniteNumber(rawAtr) && rawAtr > 0
    ? rawAtr
    : Math.max(row.high - row.low, price * 0.01);

  if (!isFiniteNumber(atr) || atr <= 0) {
    reject('Invalid ATR calculation');
    return finish();
  }

  const adx = clamp(safeNumber(row.adx, 20), 0, 100);
  const rsi = clamp(safeNumber(row.rsi, 50), 0, 100);
  const relVol = Math.max(0, safeNumber(row.relVol, 1));

  // Guard against invalid regime fields so downstream
  // comparisons never silently pass or fail on NaN.
  const efficiencyRatio = isFiniteNumber(regime.efficiencyRatio)
    ? regime.efficiencyRatio
    : 1;
  const volatilityRatio = isFiniteNumber(regime.volatilityRatio)
    ? regime.volatilityRatio
    : 0;

  const isDaytrade = tradeStyle === 'daytrade';

  // --------------------------------------------------
  // 2. TREND AND MOMENTUM CONFIRMATION
  // --------------------------------------------------

  if (!mtf.validatedReversalAllowed) {
    if (isBuy && trendFeature > 0.55 && momentumFeature < -0.55) {
      reject(
        'Strong bearish momentum contradicts bullish trend',
        SCORE.SEVERE_CONTRADICTION
      );
    }

    if (isSell && trendFeature < -0.55 && momentumFeature > 0.55) {
      reject(
        'Strong bullish momentum contradicts bearish trend',
        SCORE.SEVERE_CONTRADICTION
      );
    }
  }

  // --------------------------------------------------
  // 3. VOLUME AND BREAKOUT CONFIRMATION
  // --------------------------------------------------

  const barRange = Math.max(row.high - row.low, 1e-8);

  const closePos = clamp(
    (row.close - row.low) / barRange,
    0,
    1
  );

  if (dataIntegrity.hasRealVolume) {
    if (isBuy && row.brkUp) {
      const minBreakoutVolume =
        regime.ttmSqueeze || structure.inDemandZone
          ? 0.95
          : 1.05;

      if (relVol < minBreakoutVolume) {
        reject(
          `Bullish breakout lacks volume (${relVol.toFixed(2)}x vs ${minBreakoutVolume.toFixed(2)}x required)`,
          20
        );
      } else if (relVol < 1.2) {
        caution(
          `Modest bullish breakout volume (${relVol.toFixed(2)}x)`,
          4
        );
      }

      // A high-volume breakout candle that closes at/near its
      // low is a classic failed breakout (bull trap), not a
      // valid breakout. Reject it instead of merely cautioning.
      if (closePos < 0.35 && relVol >= 1.2) {
        if (closePos < 0.25 && relVol >= 1.5) {
          reject(
            'Failed bullish breakout: high-volume bar closed at candle lows',
            SCORE.FAILED_BREAKOUT_CLOSE
          );
        } else {
          caution('Bullish breakout closed weak near candle lows', 7);
        }
      }
    }

    if (isSell && row.brkDn) {
      if (relVol < 0.85) {
        reject(
          `Bearish breakdown lacks volume (${relVol.toFixed(2)}x < 0.85x)`,
          20
        );
      }

      // Mirror of the bull-trap check: a high-volume breakdown
      // candle that closes at/near its highs is a failed breakdown.
      if (closePos > 0.85 && relVol >= 1.5) {
        reject(
          'Failed bearish breakdown: high-volume bar closed at candle highs',
          SCORE.FAILED_BREAKOUT_CLOSE
        );
      } else if (closePos > 0.78) {
        caution('Bearish breakdown reclaimed strongly from lows', 7);
      }
    }

    if (isBuy && volumeFeature < -0.55 && row.close < row.open) {
      caution('Negative volume flow contradicts BUY signal', 7);
    }

    if (isSell && volumeFeature > 0.55 && row.close > row.open) {
      caution('Positive volume flow contradicts SELL signal', 7);
    }
  } else {
    caution('Real volume unavailable; volume confirmation skipped', 5);
  }

  // --------------------------------------------------
  // 4. CHART PATTERN VERIFICATION
  // --------------------------------------------------

  const patterns = structure.chartPatterns ?? [];

  const matchingConfirmedPattern = patterns.find(
    cp =>
      cp.status === 'BREAKOUT_CONFIRMED' &&
      ((isBuy && cp.bias === 'BULLISH') ||
       (isSell && cp.bias === 'BEARISH'))
  );

  const matchingUnconfirmedPattern = patterns.find(
    cp =>
      cp.status === 'UNCONFIRMED_LOW_VOL' &&
      ((isBuy && cp.bias === 'BULLISH') ||
       (isSell && cp.bias === 'BEARISH'))
  );

  const directionalBreakout = isBuy
    ? Boolean(row.brkUp)
    : Boolean(row.brkDn);

  if (matchingUnconfirmedPattern && !matchingConfirmedPattern) {
    if (dataIntegrity.hasRealVolume && relVol < 0.9) {
      reject(
        `${matchingUnconfirmedPattern.name}: insufficient breakout volume`,
        20
      );
    } else {
      caution(
        `${matchingUnconfirmedPattern.name}: breakout not confirmed`,
        SCORE.UNCONFIRMED_PATTERN
      );
    }
  }

  if (matchingConfirmedPattern) {
    entryQualityScore +=
      matchingConfirmedPattern.volumeConfirmed
        ? SCORE.CONFIRMED_PATTERN
        : SCORE.CONFIRMED_PATTERN_UNVERIFIED_VOLUME;
  }

  // --------------------------------------------------
  // 5. MARKET REGIME AND VOLATILITY
  // --------------------------------------------------

  if (
    regime.detailedRegime === 'SIDEWAYS / RANGE' &&
    adx < 13 &&
    efficiencyRatio < 0.12 &&
    relVol < 0.85 &&
    !structure.inDemandZone &&
    !structure.inSupplyZone &&
    structure.liquiditySweep === 'NONE' &&
    !matchingConfirmedPattern
  ) {
    reject(
      `Weak sideways market (ADX ${adx.toFixed(1)}, ER ${efficiencyRatio.toFixed(2)})`,
      22
    );
  }

  if (
    regime.detailedRegime === 'UNUSUAL / DISLOCATED' &&
    volatilityRatio > 2.8
  ) {
    reject(
      `Extreme volatility dislocation (${volatilityRatio}x)`,
      25
    );
  }

  // --------------------------------------------------
  // 6. EMA DISTANCE AND ENTRY EXTENSION
  // --------------------------------------------------

  const ema21 = safeNumber(row.emaFast, price);
  const ema200 = safeNumber(row.emaSlow, ema21);
  const emaMid = safeNumber(row.emaMid, ema21);

  const distEma21Atr = (price - ema21) / atr;
  const distEma200Atr = (price - ema200) / atr;

  const volRating = clamp(
    safeNumber(regime.volatilityRating, 5),
    0,
    10
  );

  const stochK = safeNumber(row.stochRsiK, 50);
  const bbZ = safeNumber(row.bbZ, 0);

  const maxStretchAtr = isDaytrade
    ? adx >= 25 ? 3.2 : 2.6
    : adx >= 25 ? 3.6 : 3.0;

  if (isBuy) {
    const parabolicBlowoff =
      (distEma21Atr > maxStretchAtr + 0.3 && rsi >= 78) ||
      (distEma21Atr > 3.9 && rsi >= 74) ||
      (bbZ > 2.9 && rsi >= 80);

    const fallingKnife =
      !uptrendPullbackSetup &&
      rsi < 34 &&
      distEma21Atr < -0.6 &&
      price < emaMid &&
      (!broadScreenerMode ||
        (rsi <= 24 &&
          row.close < row.open &&
          (row.macdHist ?? 0) < 0 &&
          !structure.inDemandZone &&
          structure.liquiditySweep !== 'BULLISH_SWEEP'));

    // A high-vol equity breakout that is NOT confirmed by a
    // chart pattern is the classic long trap. Volume-confirmed
    // patterns are excluded so this never contradicts section 4.
    const ranWithoutConfirmation =
      (row.brkUp && !matchingConfirmedPattern) ||
      (structure.bos === 'BULLISH' && !matchingConfirmedPattern);

    const confirmedBullExpansion =
      (Boolean(row.brkUp) && relVol >= 1.15 && closePos >= 0.52) ||
      Boolean(matchingConfirmedPattern) ||
      (structure.bos === 'BULLISH' && relVol >= 1.25);
    const highVolLongTrap =
      !uptrendPullbackSetup &&
      !isDaytrade &&
      market === 'stocks' &&
      dataIntegrity.hasRealVolume &&
      !confirmedBullExpansion &&
      (broadScreenerMode
        ? (
            (volRating >= 8 &&
              !structure.inDemandZone &&
              !mtf.validatedReversalAllowed &&
              (ranWithoutConfirmation || distEma21Atr > 1.8 || distEma200Atr > 3.2)) ||
            (volRating >= 7 &&
              adx < 16 &&
              relVol < 1.0 &&
              !structure.inDemandZone &&
              (revBullHits ?? 0) < 3)
          )
        : (
            (volRating >= 7 &&
              !structure.inDemandZone &&
              !mtf.validatedReversalAllowed &&
              (ranWithoutConfirmation || distEma21Atr > 1.2 || distEma200Atr > 2.5)) ||
            (volRating >= 6 &&
              adx < 19 &&
              !structure.inDemandZone &&
              (revBullHits ?? 0) < 3)
          ));

    const unconfirmedCounterReversal =
      setupType === 'REVERSAL' &&
      mtf.macroBias === 'BEARISH' &&
      !mtf.validatedReversalAllowed &&
      revBullHits !== undefined &&
      revBullHits < 2;

    if (parabolicBlowoff) {
      reject(
        `Overextended BUY (+${distEma21Atr.toFixed(1)} ATR from EMA21, RSI ${rsi.toFixed(0)})`,
        35
      );
      entryTimingLabel = 'EXTENDED / LATE';
    } else if (fallingKnife) {
      reject('Falling knife: bearish momentum remains active', 30);
    } else if (highVolLongTrap) {
      reject(
        `High-volatility equity BUY trap (volatility ${volRating}/10)`,
        28
      );
    } else if (uptrendPullbackSetup) {
      entryTimingLabel = 'OPTIMAL PULLBACK';
      entryQualityScore += SCORE.OPTIMAL_PULLBACK;
    } else if (unconfirmedCounterReversal) {
      reject(
        `Unconfirmed counter-trend BUY reversal (${revBullHits}/4 confirmations)`,
        22
      );
    } else if (distEma200Atr > 4.6 && rsi > 72) {
      caution('Late-stage macro extension above EMA200', 16);
      entryTimingLabel = 'EXTENDED / LATE';
    } else if (
      distEma21Atr > maxStretchAtr &&
      rsi > 75 &&
      stochK > 90
    ) {
      caution('Late BUY entry above EMA21', 14);
      entryTimingLabel = 'EXTENDED / LATE';
    } else if (
      directionalBreakout ||
      structure.bos === 'BULLISH' ||
      matchingConfirmedPattern
    ) {
      entryTimingLabel = 'BREAKOUT TRIGGER';
      entryQualityScore += SCORE.BREAKOUT;
    } else if (
      distEma21Atr >= -0.4 &&
      distEma21Atr <= 1.6
    ) {
      entryTimingLabel = 'OPTIMAL PULLBACK';
      entryQualityScore += SCORE.OPTIMAL_PULLBACK;
    } else if (distEma21Atr > maxStretchAtr) {
      // Stretched entry with no breakout evidence: not a valid
      // pullback, and not late-stage enough to have been caught
      // above. Report it accurately instead of mislabeling.
      caution(
        `Late BUY entry above EMA21 (${distEma21Atr.toFixed(1)} ATR, no breakout)`,
        SCORE.EXTENDED_ENTRY_PENALTY
      );
      entryTimingLabel = 'EXTENDED / LATE';
    }
  }

  if (isSell) {
    const oversoldSnapback =
      (distEma21Atr < -(maxStretchAtr + 0.4) && rsi <= 22) ||
      (bbZ < -2.9 && rsi <= 20);

    const oversoldEquityShortTrap =
      !isDaytrade &&
      market === 'stocks' &&
      !bearBounceShortSetup &&
      ((rsi <= 33 && distEma21Atr < -0.9) ||
        (row.emaSlow !== undefined && distEma200Atr < -2.4 && rsi < 42));

    const panicWashoutShortTrap =
      !isDaytrade &&
      market === 'stocks' &&
      !bearBounceShortSetup &&
      marketContext !== undefined &&
      ((marketContext.spyRsi5 !== undefined && marketContext.spyRsi5 < 34) ||
        (marketContext.vixSpikeRatio !== undefined && marketContext.vixSpikeRatio >= 1.15));

    // Mirror of the buy-side parabolic check: selling after a
    // stretched rally is chasing, not a fresh edge.
    const confirmedOverboughtReversal =
      broadScreenerMode &&
      rsi >= 78 &&
      (row.patterns.bearishEngulfing ||
        row.patterns.shootingStar ||
        structure.bos === 'BEARISH' ||
        structure.choch === 'BEARISH' ||
        structure.liquiditySweep === 'BEARISH_SWEEP' ||
        Boolean(matchingConfirmedPattern));
    const overboughtChase =
      !bearBounceShortSetup &&
      !confirmedOverboughtReversal &&
      ((distEma21Atr > maxStretchAtr + 0.3 && rsi >= 78) ||
        (distEma21Atr > 3.9 && rsi >= 74) ||
        (bbZ > 2.9 && rsi >= 80));

    const unconfirmedBearReversal =
      setupType === 'REVERSAL' &&
      mtf.macroBias === 'BULLISH' &&
      !mtf.validatedReversalAllowed &&
      revBearHits !== undefined &&
      revBearHits < 2;

    if (oversoldSnapback) {
      reject(
        `Overextended SELL (${distEma21Atr.toFixed(1)} ATR below EMA21, RSI ${rsi.toFixed(0)})`,
        35
      );
      entryTimingLabel = 'EXTENDED / LATE';
    } else if (oversoldEquityShortTrap) {
      reject(
        `Overextended SELL (oversold ${distEma200Atr.toFixed(1)} ATR from EMA200, RSI ${rsi.toFixed(0)})`,
        30
      );
      entryTimingLabel = 'EXTENDED / LATE';
    } else if (panicWashoutShortTrap) {
      reject(
        'Overextended SELL: broad market panic washout favors snapback bounce',
        30
      );
      entryTimingLabel = 'EXTENDED / LATE';
    } else if (overboughtChase) {
      reject(
        `Overextended SELL (chasing a stretched rally, +${distEma21Atr.toFixed(1)} ATR from EMA21, RSI ${rsi.toFixed(0)})`,
        35
      );
      entryTimingLabel = 'EXTENDED / LATE';
    } else if (bearBounceShortSetup) {
      entryTimingLabel = 'OPTIMAL PULLBACK';
      entryQualityScore += SCORE.OPTIMAL_PULLBACK;
    } else if (unconfirmedBearReversal) {
      reject(
        `Unconfirmed counter-trend SELL reversal (${revBearHits}/4 confirmations)`,
        22
      );
    } else if (distEma200Atr < -4.2 && rsi < 28) {
      caution('Extended macro selloff below EMA200', 14);
      entryTimingLabel = 'EXTENDED / LATE';
    } else if (distEma200Atr > 4.6 && rsi > 72) {
      // Selling far above EMA200 in a strong uptrend.
      caution('SELL against macro uptrend extended above EMA200', 16);
      entryTimingLabel = 'EXTENDED / LATE';
    } else if (
      directionalBreakout ||
      structure.bos === 'BEARISH' ||
      matchingConfirmedPattern
    ) {
      entryTimingLabel = 'BREAKOUT TRIGGER';
      entryQualityScore += SCORE.BREAKOUT;
    } else if (
      distEma21Atr <= 0.4 &&
      distEma21Atr >= -1.6
    ) {
      entryTimingLabel = 'OPTIMAL PULLBACK';
      entryQualityScore += SCORE.OPTIMAL_PULLBACK;
    } else if (distEma21Atr > maxStretchAtr) {
      caution(
        `Late SELL entry above EMA21 (${distEma21Atr.toFixed(1)} ATR, no breakdown)`,
        SCORE.EXTENDED_ENTRY_PENALTY
      );
      entryTimingLabel = 'EXTENDED / LATE';
    } else if (distEma21Atr < -maxStretchAtr) {
      caution(
        `Late SELL entry below EMA21 (${distEma21Atr.toFixed(1)} ATR, no breakdown)`,
        SCORE.EXTENDED_ENTRY_PENALTY
      );
      entryTimingLabel = 'EXTENDED / LATE';
    }
  }

  // --------------------------------------------------
  // 7. FALSE BREAKOUTS AND LIQUIDITY SWEEPS
  // --------------------------------------------------

  if (
    isBuy &&
    structure.falseBreakout === 'FAILED_BULL_BREAKOUT'
  ) {
    reject(
      'Failed bullish breakout: price returned into previous range',
      20
    );
  }

  if (
    isSell &&
    structure.falseBreakout === 'FAILED_BEAR_BREAKDOWN'
  ) {
    reject(
      'Failed bearish breakdown: price reclaimed previous range',
      20
    );
  }

  if (
    isBuy &&
    structure.liquiditySweep === 'BEARISH_SWEEP'
  ) {
    caution('Bearish liquidity sweep against BUY setup', 8);
  }

  if (
    isSell &&
    structure.liquiditySweep === 'BULLISH_SWEEP'
  ) {
    caution('Bullish liquidity sweep against SELL setup', 8);
  }

  // --------------------------------------------------
  // 8. MACRO TREND, MARKET STRUCTURE AND EMA CONFIRMATION
  // --------------------------------------------------

  // Buying into bearish structure (or selling into bullish
  // structure) with no breakout/confirmed pattern is a
  // counter-trend entry worth flagging.
  if (
    isBuy &&
    structure.bos === 'BEARISH' &&
    !directionalBreakout &&
    !matchingConfirmedPattern
  ) {
    caution(
      'BUY against bearish market structure (no breakout)',
      SCORE.STRUCTURE_CONFLICT_PENALTY
    );
  }

  if (
    isSell &&
    structure.bos === 'BULLISH' &&
    !directionalBreakout &&
    !matchingConfirmedPattern
  ) {
    caution(
      'SELL against bullish market structure (no breakdown)',
      SCORE.STRUCTURE_CONFLICT_PENALTY
    );
  }

  if (
    !mtf.validatedReversalAllowed &&
    row.emaSlow !== undefined &&
    row.emaMid !== undefined
  ) {
    const macroDowntrend =
      price < row.emaSlow && row.emaMid < row.emaSlow;
    const macroUptrend =
      price > row.emaSlow && row.emaMid > row.emaSlow;

    if (macroDowntrend) {
      if (signal === 'STRONG BUY') {
        reject(
          'STRONG BUY contradicts EMA200 macro downtrend',
          18
        );
      } else if (isBuy) {
        caution('BUY against EMA200 macro downtrend', SCORE.MACRO_CONFLICT_BIAS_PENALTY);
      }
    }

    if (macroUptrend) {
      if (signal === 'STRONG SELL') {
        reject(
          'STRONG SELL contradicts EMA200 macro uptrend',
          18
        );
      } else if (isSell) {
        caution('SELL against EMA200 macro uptrend', SCORE.MACRO_CONFLICT_BIAS_PENALTY);
      }
    }
  }

  // --------------------------------------------------
  // 9. RISK/REWARD VALIDATION
  // --------------------------------------------------

  if (riskReward === null) {
    caution(
      'Risk/reward ratio unavailable; edge unverified',
      SCORE.RR_UNAVAILABLE_PENALTY
    );
  } else if (!isFiniteNumber(riskReward) || riskReward <= 0) {
    reject('Invalid risk/reward calculation', 20);
  } else if (riskReward < 1.5) {
    reject(
      `Unfavorable risk/reward (${riskReward.toFixed(2)}:1 < 1.5:1)`,
      SCORE.LOW_RISK_REWARD
    );
  }

  // --------------------------------------------------
  // 10. SUPPORT AND RESISTANCE
  // --------------------------------------------------

  if (
    isBuy &&
    structure.distToResistanceAtr !== null &&
    structure.distToResistanceAtr < 0.6 &&
    !row.brkUp
  ) {
    if (
      row.patterns.bearishEngulfing ||
      row.patterns.shootingStar
    ) {
      reject(
        `Bearish rejection immediately below resistance (${structure.distToResistanceAtr} ATR)`,
        22
      );
    } else {
      caution('Immediate resistance above BUY entry', 6);
    }
  } else if (
    isBuy &&
    row.patterns.bearishEngulfing &&
    !structure.inDemandZone
  ) {
    caution('Bearish engulfing candle against BUY', 8);
  }

  if (
    isSell &&
    structure.distToSupportAtr !== null &&
    structure.distToSupportAtr < 0.6 &&
    !row.brkDn
  ) {
    if (
      row.patterns.bullishEngulfing ||
      row.patterns.hammer
    ) {
      reject(
        `Bullish rejection immediately above support (${structure.distToSupportAtr} ATR)`,
        22
      );
    } else {
      caution('Immediate support below SELL entry', 6);
    }
  } else if (
    isSell &&
    row.patterns.bullishEngulfing &&
    !structure.inSupplyZone
  ) {
    caution('Bullish engulfing candle against SELL', 8);
  }

  // --------------------------------------------------
  // 11. TRANSACTION COST AND NET EDGE VALIDATION
  // --------------------------------------------------

  if (validExpectedMove <= 0) {
    reject('Expected price movement is zero or negative', 25);
  } else if (
    validExpectedMove <= estimatedRoundTripCostPct * 2.2
  ) {
    reject(
      `Insufficient expected edge (${validExpectedMove.toFixed(3)}% vs ${(estimatedRoundTripCostPct * 2.2).toFixed(3)}% required after cost buffer)`,
      25
    );
  }

  // --------------------------------------------------
  // 12. FINAL DECISION
  // --------------------------------------------------

  return finish();
}

