import {
  AdaptiveMarketCondition,
  IndicatorRow,
  IndicatorWeightCategory,
  MarketStructureAnalysis,
  OHLCV,
  RegimeAnalysis,
  WeightedCategoryScore,
  WeightedIndicatorBreakdown,
} from '../types/market';

export const BASE_INDICATOR_WEIGHTS: Record<IndicatorWeightCategory, number> = {
  marketStructure: 0.25,
  trendConfirmation: 0.20,
  volumeAnalysis: 0.20,
  momentum: 0.15,
  volatility: 0.10,
  candlestickPatterns: 0.10,
};

const CATEGORY_LABELS: Record<IndicatorWeightCategory, string> = {
  marketStructure: 'Market Structure',
  trendConfirmation: 'Trend Confirmation',
  volumeAnalysis: 'Volume Analysis',
  momentum: 'Momentum',
  volatility: 'Volatility & Squeeze',
  candlestickPatterns: 'Candlestick Patterns',
};

const CATEGORIES: IndicatorWeightCategory[] = [
  'marketStructure',
  'trendConfirmation',
  'volumeAnalysis',
  'momentum',
  'volatility',
  'candlestickPatterns',
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: number | null | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const round4 = (v: number): number => Math.round(v * 10000) / 10000;

export function normalizeWeightMap(
  raw: Record<IndicatorWeightCategory, number>
): Record<IndicatorWeightCategory, number> {
  const positive: Record<IndicatorWeightCategory, number> = { ...BASE_INDICATOR_WEIGHTS };
  let sum = 0;
  for (const cat of CATEGORIES) {
    const val = Math.max(0.03, finiteOr(raw[cat], BASE_INDICATOR_WEIGHTS[cat]));
    positive[cat] = val;
    sum += val;
  }
  const denom = sum > 0 ? sum : 1;
  const normalized = { ...positive };
  for (const cat of CATEGORIES) {
    normalized[cat] = round4(positive[cat] / denom);
  }
  return normalized;
}

export function classifyAdaptiveMarketCondition(
  row: IndicatorRow,
  regime?: RegimeAnalysis,
  structure?: MarketStructureAnalysis
): AdaptiveMarketCondition {
  const adx = finiteOr(row.adx, 20);
  const er = finiteOr(regime?.efficiencyRatio, 0.4);
  const volRating = finiteOr(regime?.volatilityRating, 5);
  const detailed = regime?.detailedRegime;

  if (
    detailed === 'TREND REVERSAL' ||
    (structure && (structure.choch !== 'NONE' || structure.liquiditySweep !== 'NONE'))
  ) {
    return 'REVERSING';
  }
  if (
    detailed === 'HIGH VOLATILITY' ||
    detailed === 'UNUSUAL / DISLOCATED' ||
    detailed === 'BREAKOUT EXPANSION' ||
    volRating >= 7
  ) {
    return 'VOLATILE';
  }
  if (
    detailed === 'SIDEWAYS / RANGE' ||
    detailed === 'CONSOLIDATION / SQUEEZE' ||
    regime?.coarseRegime === 'CHOPPY / RANGE' ||
    (adx < 17 && er < 0.25)
  ) {
    return 'RANGING';
  }
  return 'TRENDING';
}

/**
 * Condition-dependent weights starting from the exact baseline prior:
 * Market structure 25%, Trend 20%, Volume 20%, Momentum 15%, Volatility 10%, Candles 10%.
 */
export function getAdaptiveWeightsForCondition(
  condition: AdaptiveMarketCondition,
  hasRealVolume: boolean,
  customPrior?: Partial<Record<IndicatorWeightCategory, number>>
): Record<IndicatorWeightCategory, number> {
  const prior: Record<IndicatorWeightCategory, number> = {
    marketStructure: customPrior?.marketStructure ?? BASE_INDICATOR_WEIGHTS.marketStructure,
    trendConfirmation: customPrior?.trendConfirmation ?? BASE_INDICATOR_WEIGHTS.trendConfirmation,
    volumeAnalysis: customPrior?.volumeAnalysis ?? BASE_INDICATOR_WEIGHTS.volumeAnalysis,
    momentum: customPrior?.momentum ?? BASE_INDICATOR_WEIGHTS.momentum,
    volatility: customPrior?.volatility ?? BASE_INDICATOR_WEIGHTS.volatility,
    candlestickPatterns: customPrior?.candlestickPatterns ?? BASE_INDICATOR_WEIGHTS.candlestickPatterns,
  };

  let mult: Record<IndicatorWeightCategory, number> = {
    marketStructure: 1,
    trendConfirmation: 1,
    volumeAnalysis: 1,
    momentum: 1,
    volatility: 1,
    candlestickPatterns: 1,
  };
  switch (condition) {
    case 'TRENDING':
      mult = {
        marketStructure: 1.0,
        trendConfirmation: 1.35,
        volumeAnalysis: 1.05,
        momentum: 0.95,
        volatility: 0.75,
        candlestickPatterns: 0.70,
      };
      break;
    case 'RANGING':
      mult = {
        marketStructure: 1.30,
        trendConfirmation: 0.55, // moving averages whipsaw in ranges
        volumeAnalysis: 1.05,
        momentum: 1.15, // contextual mean-reversion RSI dominates
        volatility: 1.10,
        candlestickPatterns: 1.10,
      };
      break;
    case 'VOLATILE':
      mult = {
        marketStructure: 1.15,
        trendConfirmation: 0.85,
        volumeAnalysis: 1.25,
        momentum: 0.80,
        volatility: 1.50,
        candlestickPatterns: 0.80,
      };
      break;
    case 'REVERSING':
      mult = {
        marketStructure: 1.28, // ChoCH / liquidity sweeps lead reversals
        trendConfirmation: 0.65,
        volumeAnalysis: 1.20,
        momentum: 1.15,
        volatility: 0.90,
        candlestickPatterns: 1.35,
      };
      break;
  }

  const adjusted: Record<IndicatorWeightCategory, number> = { ...prior };
  for (const cat of CATEGORIES) {
    adjusted[cat] = prior[cat] * mult[cat];
  }

  if (!hasRealVolume) {
    // Zero-volume spot FX feeds cannot use OBV/RelVol — redistribute cleanly to structure & price action
    const volWt = adjusted.volumeAnalysis;
    adjusted.marketStructure += volWt * 0.5;
    adjusted.trendConfirmation += volWt * 0.3;
    adjusted.candlestickPatterns += volWt * 0.2;
    const activeCats = CATEGORIES.filter((c) => c !== 'volumeAnalysis');
    let sum = 0;
    const fxNorm: Record<IndicatorWeightCategory, number> = { ...adjusted, volumeAnalysis: 0 };
    for (const c of activeCats) {
      fxNorm[c] = Math.max(0.03, finiteOr(adjusted[c], BASE_INDICATOR_WEIGHTS[c]));
      sum += fxNorm[c];
    }
    const denom = sum > 0 ? sum : 1;
    for (const c of activeCats) {
      fxNorm[c] = round4(fxNorm[c] / denom);
    }
    return fxNorm;
  }

  return normalizeWeightMap(adjusted);
}

/**
 * Computes orthogonalized sub-scores per category at bar index `i`, strictly preventing
 * redundant correlated indicators (e.g., 4 stacked EMAs or RSI + StochRSI + ROC) from
 * casting independent duplicate votes.
 */
export function computeCategoryScoresAt(
  i: number,
  rows: IndicatorRow[],
  candles: OHLCV[],
  hasRealVolume: boolean,
  regime?: RegimeAnalysis,
  structure?: MarketStructureAnalysis,
  divergence: 'bullish' | 'bearish' | 'none' = 'none'
): {
  scores: Record<IndicatorWeightCategory, { raw: number; deduplicated: number; note?: string }>;
  trendSignal: number;
  momentumSignal: number;
} {
  const row = rows[i];
  const prev = i > 0 ? rows[i - 1] : row;
  const price = finiteOr(row.close, candles[i]?.close ?? 1);
  const atr = Math.max(
    finiteOr(row.atr, Math.max(row.high - row.low, price * 0.01)),
    price * 0.001,
    1e-6
  );

  // 1. Market Structure (HH/HL, BOS, ChoCH, sweeps, Demand/Supply, Donchian breakout)
  let msRaw = 0;
  let msSubCount = 0;
  if (structure) {
    const subVotes: number[] = [];
    if (structure.swingTrend === 'BULLISH_HH_HL') subVotes.push(0.55);
    else if (structure.swingTrend === 'BEARISH_LH_LL') subVotes.push(-0.55);
    if (structure.bos === 'BULLISH') subVotes.push(0.75);
    else if (structure.bos === 'BEARISH') subVotes.push(-0.75);
    if (structure.choch === 'BULLISH') subVotes.push(0.85);
    else if (structure.choch === 'BEARISH') subVotes.push(-0.85);
    if (structure.liquiditySweep === 'BULLISH_SWEEP') subVotes.push(0.65);
    else if (structure.liquiditySweep === 'BEARISH_SWEEP') subVotes.push(-0.65);
    if (structure.falseBreakout === 'FAILED_BULL_BREAKOUT') subVotes.push(-0.85);
    else if (structure.falseBreakout === 'FAILED_BEAR_BREAKDOWN') subVotes.push(0.85);
    if (structure.inDemandZone) subVotes.push(0.45);
    if (structure.inSupplyZone) subVotes.push(-0.45);
    msSubCount = subVotes.length;
    msRaw = subVotes.reduce((a, b) => a + b, 0);
  } else {
    // Fast causal structural proxy from Donchian & swing position when structure object is omitted
    if (row.brkUp) {
      msRaw += 0.65;
      msSubCount++;
    } else if (row.brkDn) {
      msRaw -= 0.65;
      msSubCount++;
    }
    if (i >= 10) {
      const p5 = rows[i - 5];
      const p10 = rows[i - 10];
      if (row.high > p5.high && row.low > p5.low && p5.low >= p10.low) {
        msRaw += 0.4;
        msSubCount++;
      } else if (row.high < p5.high && row.low < p5.low && p5.high <= p10.high) {
        msRaw -= 0.4;
        msSubCount++;
      }
    }
  }
  const msNorm = Math.tanh(msRaw * 0.65);
  // Dampen if Donchian breakout & BOS both fired on the exact same bar (correlated breakout event)
  const bothBreakoutSignals = Boolean(
    structure && ((structure.bos === 'BULLISH' && row.brkUp) || (structure.bos === 'BEARISH' && row.brkDn))
  );
  const msDedup = bothBreakoutSignals ? msNorm * 0.92 : msNorm;

  // 2. Trend Confirmation (EMA stack, Supertrend, ADX DI spread, Donchian mid)
  // Average correlated moving averages into ONE trend vector before combining with ADX.
  const e9 = finiteOr(row.ema9, finiteOr(row.emaFast, price));
  const e21 = finiteOr(row.emaFast, price);
  const e50 = finiteOr(row.emaMid, e21);
  const e200 = finiteOr(row.emaSlow, e50);
  const prevE21 = finiteOr(prev.emaFast, e21);
  const dist200 = (price - e200) / atr;

  let erLocal = finiteOr(regime?.efficiencyRatio, NaN);
  if (!Number.isFinite(erLocal)) {
    if (i >= 10) {
      let path = 0;
      for (let k = i - 9; k <= i; k++) {
        path += Math.abs(finiteOr(rows[k].close, price) - finiteOr(rows[k - 1].close, price));
      }
      const anchor = finiteOr(rows[i - 10].close, price);
      erLocal = path > 1e-8 ? clamp(Math.abs(price - anchor) / path, 0, 1) : 0.35;
    } else {
      erLocal = 0.4;
    }
  }

  const maSpread = Math.tanh(((e9 - e21) * 0.35 + (e21 - e50) * 0.35 + (e50 - e200) * 0.30) / atr * 0.5);
  const maSlope = Math.tanh(((e21 - prevE21) / atr) * 2.5);
  const stVote = row.supertrendBull === undefined ? 0 : row.supertrendBull ? 0.6 : -0.6;
  const donM = finiteOr(row.donM, NaN);
  const donVote = Number.isFinite(donM) ? clamp((price - donM) / (2 * atr), -0.6, 0.6) : 0;

  // Moving-average family blended by average, NOT sum — prevents 4 correlated MAs from 4x-voting!
  const maClusterScore = (maSpread * 0.45 + maSlope * 0.25 + stVote * 0.18 + donVote * 0.12);
  const adx = finiteOr(row.adx, 20);
  const diP = finiteOr(row.diPlus, 20);
  const diM = finiteOr(row.diMinus, 20);
  const diSpread = diP + diM > 0 ? (diP - diM) / (diP + diM) : 0;
  const adxConf = clamp((adx - 12) / 28, 0.2, 1.0);
  const adxDirVote = Math.tanh(diSpread * adxConf * 2.0);

  const trendRaw = clamp(maClusterScore * 0.72 + adxDirVote * 0.28, -1, 1);
  // Extra redundancy check: when all 4 MA proxies have identical sign, apply mild correlation shrinkage
  const sameSignCluster =
    Math.sign(maSpread) !== 0 &&
    Math.sign(maSpread) === Math.sign(stVote) &&
    Math.sign(maSpread) === Math.sign(donVote);
  let trendDedup = sameSignCluster ? Math.tanh(trendRaw * 0.96) : trendRaw;
  if (erLocal < 0.25) {
    trendDedup *= clamp(0.42 + erLocal * 1.9, 0.42, 1.0);
  }
  // Dampen only true parabolic macro overextension (dist200 > 3.8 + elevated RSI), keeping healthy trend momentum intact
  const rsiLocal = clamp(finiteOr(row.rsi, 50), 0, 100);
  if (trendDedup > 0 && dist200 > 3.8 && rsiLocal >= 74) {
    trendDedup *= clamp(1 - (dist200 - 3.8) * 0.24, 0.35, 1.0);
  } else if (trendDedup < 0 && dist200 < -3.2 && rsiLocal <= 34) {
    trendDedup *= clamp(1 - (-dist200 - 3.2) * 0.28, 0.3, 1.0);
  }

  // 3. Volume Analysis (OBV flow + RelVol candle acceptance; strictly 0 if zero-volume FX)
  let volRaw = 0;
  let volDedup = 0;
  let volNote: string | undefined;
  if (hasRealVolume) {
    const rv = Math.max(0, finiteOr(row.relVol, 1));
    const range = Math.max(row.high - row.low, 1e-8);
    const closeLoc = clamp(((row.close - row.low) / range) * 2 - 1, -1, 1);
    const bodyEff = clamp((row.close - row.open) / range, -1, 1);
    const participation = clamp((rv - 0.7) / 1.1, 0, 1.3);
    const barPressure = (closeLoc * 0.65 + bodyEff * 0.35) * participation;

    const obv = finiteOr(row.obv, NaN);
    const obvEma = finiteOr(row.obvEma, NaN);
    const prevObv = finiteOr(prev.obv, NaN);
    let obvFlow = 0;
    if (Number.isFinite(obv) && Number.isFinite(obvEma)) {
      obvFlow += obv > obvEma ? 0.38 : obv < obvEma ? -0.38 : 0;
    }
    if (Number.isFinite(obv) && Number.isFinite(prevObv)) {
      obvFlow += obv > prevObv ? 0.18 : obv < prevObv ? -0.18 : 0;
    }
    volRaw = Math.tanh(obvFlow + barPressure * 0.75);
    volDedup = volRaw;
  } else {
    volNote = 'Zero-volume feed (redistributed)';
  }

  // 4. Momentum (MACD histogram + contextual RSI + divergence + ROC10; StochRSI & ROC blended cleanly)
  const hist = finiteOr(row.macdHist, 0);
  const prevHist = finiteOr(prev.macdHist, hist);
  const macdCore = Math.tanh((hist / atr) * 2.5 + clamp(((hist - prevHist) / atr) * 2.0, -0.4, 0.4));
  const rsi = clamp(finiteOr(row.rsi, 50), 0, 100);
  const prevRsi = clamp(finiteOr(prev.rsi, rsi), 0, 100);
  // Contextual RSI: momentum continuation 60-76 positive, extreme exhaustion (>78) negative, capitulation bounce positive
  const rsiCtx =
    rsi <= 30
      ? clamp((30 - rsi) / 22, 0, 0.85)
      : rsi >= 78
      ? -clamp((rsi - 78) / 18, 0, 0.88)
      : price > e21 && e21 >= e50 && rsi >= 60 && rsi <= 76
      ? 0.52
      : dist200 >= -0.4 && dist200 <= 3.0 && rsi >= 50 && rsi < 60 && rsi > prevRsi
      ? 0.25
      : price < e200 && rsi > 52 && rsi > prevRsi
      ? 0.36
      : trendDedup < -0.25 && dist200 >= -2.7 && rsi >= 37 && rsi <= 56 && (rsi < prevRsi || price < e21)
      ? -0.42
      : 0;
  const stochK = finiteOr(row.stochRsiK, 50);
  const stochD = finiteOr(row.stochRsiD, 50);
  const stochSpread = clamp((stochK - stochD) / 40, -0.5, 0.5);
  const roc10 = clamp(finiteOr(row.roc10, 0) / 12, -0.8, 0.8);
  const divTerm = divergence === 'bullish' ? 0.65 : divergence === 'bearish' ? -0.65 : 0;

  // Oscillator pair (RSI + StochRSI) is blended by mean to avoid double-counting oscillators
  const oscCluster = rsiCtx * 0.65 + stochSpread * 0.35;
  // Momentum pair (MACD + ROC10) blended by weighted average so MACD and ROC10 share one slot
  const velCluster = macdCore * 0.72 + roc10 * 0.28;

  const momRaw = clamp(velCluster * 0.52 + oscCluster * 0.34 + divTerm * 0.40, -1, 1);
  // If ROC10 and MACD point identically without divergence, slight collinear shrinkage
  const oscSameSign = Math.sign(macdCore) !== 0 && Math.sign(macdCore) === Math.sign(roc10);
  let momDedup = oscSameSign ? clamp(velCluster * 0.48 + oscCluster * 0.34 + divTerm * 0.4, -1, 1) : momRaw;
  if (dist200 > 3.2 && rsi > 66 && momDedup > 0) {
    momDedup *= 0.45;
  }

  // 5. Volatility (TTM Squeeze release, Bollinger Z headroom, historical volatility control)
  const bbZ = finiteOr(row.bbZ, 0);
  const volRating = finiteOr(regime?.volatilityRating, 5);
  let volaRaw = 0;
  if (row.ttmSqueeze) {
    if (row.brkUp && dist200 <= 3.3) volaRaw += 0.75;
    else if (row.brkDn && dist200 >= -2.9) volaRaw -= 0.75;
    else volaRaw += trendDedup * 0.35;
  }
  if (dist200 > 3.3) {
    volaRaw -= clamp((dist200 - 3.3) * 0.45, 0.2, 0.85);
  } else if (dist200 < -3.0) {
    volaRaw += clamp((-dist200 - 3.0) * 0.45, 0.2, 0.85);
  }
  if (bbZ > 2.3) volaRaw -= clamp((bbZ - 2.3) * 0.5, 0, 0.85);
  else if (bbZ < -2.3) volaRaw += clamp((-bbZ - 2.3) * 0.5, 0, 0.85);
  else if (volRating <= 5 && erLocal >= 0.34 && Math.abs(trendDedup) > 0.2) {
    volaRaw += Math.sign(trendDedup) * 0.35;
  }
  const volaNorm = clamp(volaRaw, -1, 1);

  // 6. Candlestick Patterns (single cluster capped cleanly)
  const p = row.patterns;
  let candleRaw = 0;
  let candleTags = 0;
  if (p.bullishEngulfing) { candleRaw += 0.6; candleTags++; }
  if (p.morningStar) { candleRaw += 0.65; candleTags++; }
  if (p.threeWhiteSoldiers) { candleRaw += 0.6; candleTags++; }
  if (p.hammer) { candleRaw += 0.45; candleTags++; }
  if (p.piercingLine) { candleRaw += 0.45; candleTags++; }
  if (p.bullishMarubozu) { candleRaw += 0.4; candleTags++; }
  if (p.bullishHarami) { candleRaw += 0.25; candleTags++; }

  if (p.bearishEngulfing) { candleRaw -= 0.6; candleTags++; }
  if (p.eveningStar) { candleRaw -= 0.65; candleTags++; }
  if (p.threeBlackCrows) { candleRaw -= 0.6; candleTags++; }
  if (p.shootingStar) { candleRaw -= 0.45; candleTags++; }
  if (p.darkCloudCover) { candleRaw -= 0.45; candleTags++; }
  if (p.bearishMarubozu) { candleRaw -= 0.4; candleTags++; }
  if (p.bearishHarami) { candleRaw -= 0.25; candleTags++; }
  if (p.hangingMan) { candleRaw -= 0.3; candleTags++; }

  if (candleTags === 0) {
    const barRange = Math.max(row.high - row.low, 1e-8);
    const barCloseLoc = ((row.close - row.low) / barRange) * 2 - 1;
    candleRaw = barCloseLoc * 0.25;
  }
  const candleNorm = clamp(candleRaw, -1, 1);
  // Multi-pattern overlap on same candle cannot count more than once
  const candleDedup = candleTags > 1 ? Math.tanh(candleRaw * 0.72) : candleNorm;

  return {
    scores: {
      marketStructure: {
        raw: round3(msNorm),
        deduplicated: round3(msDedup),
        note: bothBreakoutSignals
          ? 'BOS & Donchian breakout de-duplicated'
          : msSubCount > 2
          ? `${msSubCount} structural factors merged`
          : undefined,
      },
      trendConfirmation: {
        raw: round3(trendRaw),
        deduplicated: round3(trendDedup),
        note: 'EMA(9/21/50/200) + Supertrend clustered into single vote + ADX',
      },
      volumeAnalysis: {
        raw: round3(volRaw),
        deduplicated: round3(volDedup),
        note: volNote,
      },
      momentum: {
        raw: round3(momRaw),
        deduplicated: round3(momDedup),
        note: oscSameSign ? 'MACD & ROC10 collinearity damped' : 'RSI & StochRSI merged',
      },
      volatility: {
        raw: round3(volaNorm),
        deduplicated: round3(volaNorm),
      },
      candlestickPatterns: {
        raw: round3(candleNorm),
        deduplicated: round3(candleDedup),
        note: candleTags > 1 ? `${candleTags} patterns capped to single candle vote` : undefined,
      },
    },
    trendSignal: trendDedup,
    momentumSignal: momDedup,
  };
}

/**
 * Causally evaluates historical bars prior to `endIdx` to measure predictive correlation
 * of each of the 6 indicator groups, returning tuned shrinkage prior weights only if
 * they remain well-bounded and informative (no overfitting, zero future leakage).
 */
export function estimateCausalCategoryPrior(
  rows: IndicatorRow[],
  candles: OHLCV[],
  endIdx: number,
  hasRealVolume: boolean,
  horizonBars: number = 5
): {
  prior: Record<IndicatorWeightCategory, number>;
  source: 'prior' | 'causally_tuned' | 'rolled_back';
  adjustments: Record<IndicatorWeightCategory, number>;
} {
  const zeroAdj: Record<IndicatorWeightCategory, number> = {
    marketStructure: 0,
    trendConfirmation: 0,
    volumeAnalysis: 0,
    momentum: 0,
    volatility: 0,
    candlestickPatterns: 0,
  };

  const minSamples = 35;
  const maxTrainBar = endIdx - horizonBars - 1;
  const startBar = Math.min(35, Math.max(15, Math.floor((endIdx + 1) * 0.2)));
  if (maxTrainBar - startBar < minSamples) {
    return { prior: { ...BASE_INDICATOR_WEIGHTS }, source: 'prior', adjustments: zeroAdj };
  }

  // Chronological Train (65%) + Unseen Validation (35%) split inside [startBar .. maxTrainBar]
  const splitBar = startBar + Math.floor((maxTrainBar - startBar) * 0.65);

  const catWins: Record<IndicatorWeightCategory, number> = { ...zeroAdj };
  const catCount: Record<IndicatorWeightCategory, number> = { ...zeroAdj };

  const evalSample = (b: number, trackStats: boolean, wMap: Record<IndicatorWeightCategory, number>) => {
    const { scores } = computeCategoryScoresAt(b, rows, candles, hasRealVolume);
    const entry = candles[b].close;
    const future = candles[b + horizonBars].close;
    if (entry <= 0 || future <= 0) return { hit: null as boolean | null, comp: 0 };
    const ret = (future - entry) / entry;
    let comp = 0;
    for (const cat of CATEGORIES) {
      const s = scores[cat].deduplicated;
      comp += wMap[cat] * s;
      if (trackStats && Math.abs(s) >= 0.15 && Math.abs(ret) > 0.001) {
        catCount[cat]++;
        if (Math.sign(s) === Math.sign(ret)) catWins[cat]++;
      }
    }
    if (Math.abs(comp) < 0.12) return { hit: null as boolean | null, comp };
    return { hit: Math.sign(comp) === Math.sign(ret), comp };
  };

  for (let b = startBar; b <= splitBar; b++) {
    evalSample(b, true, BASE_INDICATOR_WEIGHTS);
  }

  // Shrinkage proposal bounded within +/-35% of base weight
  const proposed: Record<IndicatorWeightCategory, number> = { ...BASE_INDICATOR_WEIGHTS };
  for (const cat of CATEGORIES) {
    if (!hasRealVolume && cat === 'volumeAnalysis') continue;
    const n = catCount[cat];
    if (n >= 10) {
      const winRate = catWins[cat] / n; // 0..1
      const shrinkage = n / (n + 24);
      const lift = (winRate - 0.5) * 1.4 * shrinkage;
      proposed[cat] = BASE_INDICATOR_WEIGHTS[cat] * clamp(1 + lift, 0.68, 1.38);
    }
  }
  const normalizedCand = normalizeWeightMap(proposed);

  // Verify strictly on unseen chronological validation split [splitBar + 1 .. maxTrainBar]
  let baseWins = 0;
  let baseTot = 0;
  let candWins = 0;
  let candTot = 0;
  for (let b = splitBar + 1; b <= maxTrainBar; b++) {
    const entry = candles[b].close;
    const future = candles[b + horizonBars].close;
    if (entry <= 0 || future <= 0) continue;
    const { scores } = computeCategoryScoresAt(b, rows, candles, hasRealVolume);
    const ret = (future - entry) / entry;
    let baseComp = 0;
    let candComp = 0;
    for (const cat of CATEGORIES) {
      const s = scores[cat].deduplicated;
      baseComp += BASE_INDICATOR_WEIGHTS[cat] * s;
      candComp += normalizedCand[cat] * s;
    }
    if (Math.abs(baseComp) >= 0.12) {
      baseTot++;
      if (Math.sign(baseComp) === Math.sign(ret)) baseWins++;
    }
    if (Math.abs(candComp) >= 0.12) {
      candTot++;
      if (Math.sign(candComp) === Math.sign(ret)) candWins++;
    }
  }

  if (candTot < 8) {
    return { prior: { ...BASE_INDICATOR_WEIGHTS }, source: 'prior', adjustments: zeroAdj };
  }
  const baseAcc = baseTot > 0 ? baseWins / baseTot : 0.5;
  const candAcc = candWins / candTot;

  // Adopt ONLY if candidate strictly meets or beats baseline on unseen validation
  if (candAcc >= baseAcc + 0.01) {
    const adjustments = { ...zeroAdj };
    for (const cat of CATEGORIES) {
      adjustments[cat] = Number((normalizedCand[cat] - BASE_INDICATOR_WEIGHTS[cat]).toFixed(4));
    }
    return { prior: normalizedCand, source: 'causally_tuned', adjustments };
  }

  return {
    prior: { ...BASE_INDICATOR_WEIGHTS },
    source: candTot >= 8 ? 'rolled_back' : 'prior',
    adjustments: zeroAdj,
  };
}

export function evaluateWeightedIndicatorsAt(
  i: number,
  rows: IndicatorRow[],
  candles: OHLCV[],
  hasRealVolume: boolean,
  regime?: RegimeAnalysis,
  structure?: MarketStructureAnalysis,
  divergence: 'bullish' | 'bearish' | 'none' = 'none',
  customPriorResult?: {
    prior: Record<IndicatorWeightCategory, number>;
    source: 'prior' | 'causally_tuned' | 'rolled_back';
    adjustments: Record<IndicatorWeightCategory, number>;
  }
): WeightedIndicatorBreakdown {
  const row = rows[i];
  const condition = classifyAdaptiveMarketCondition(row, regime, structure);
  const { scores } = computeCategoryScoresAt(
    i,
    rows,
    candles,
    hasRealVolume,
    regime,
    structure,
    divergence
  );
  const priorInfo = customPriorResult ?? {
    prior: BASE_INDICATOR_WEIGHTS,
    source: 'prior' as const,
    adjustments: {
      marketStructure: 0,
      trendConfirmation: 0,
      volumeAnalysis: 0,
      momentum: 0,
      volatility: 0,
      candlestickPatterns: 0,
    },
  };
  const activeWeights = getAdaptiveWeightsForCondition(condition, hasRealVolume, priorInfo.prior);

  let composite = 0;
  const categories: WeightedCategoryScore[] = CATEGORIES.map((cat) => {
    const s = scores[cat];
    const activeW = activeWeights[cat];
    const contribution = activeW * s.deduplicated;
    composite += contribution;
    return {
      category: cat,
      label: CATEGORY_LABELS[cat],
      baseWeight: Number(BASE_INDICATOR_WEIGHTS[cat].toFixed(3)),
      activeWeight: Number(activeW.toFixed(3)),
      rawScore: s.raw,
      deduplicatedScore: s.deduplicated,
      weightedContribution: Number(contribution.toFixed(4)),
      ...(s.note ? { redundancyNote: s.note } : {}),
    };
  });

  return {
    regimeMode: condition,
    compositeScore: Number(clamp(composite, -1, 1).toFixed(4)),
    weightsSource: priorInfo.source,
    categories,
    weightAdjustments: priorInfo.adjustments,
  };
}
