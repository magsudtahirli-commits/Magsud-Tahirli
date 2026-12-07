import {
  ConfidenceCalibrationBucket,
  ConfidenceCalibrationReport,
  IndicatorRow,
  IndicatorWeightCategory,
  MarketStructureAnalysis,
  MarketType,
  OHLCV,
  ProjectedMoveBreakdown,
  RegimeAnalysis,
  SelfLearningIteration,
  SelfLearningReport,
  Timeframe,
  TradeStyle,
} from '../types/market';
import {
  BASE_INDICATOR_WEIGHTS,
  classifyAdaptiveMarketCondition,
  computeCategoryScoresAt,
  getAdaptiveWeightsForCondition,
  normalizeWeightMap,
} from './indicatorWeights';
import { getRoundTripTransactionCostPct } from './falseSignalFilter';

const CATEGORIES: IndicatorWeightCategory[] = [
  'marketStructure',
  'trendConfirmation',
  'volumeAnalysis',
  'momentum',
  'volatility',
  'candlestickPatterns',
];

const CATEGORY_DISPLAY: Record<IndicatorWeightCategory, string> = {
  marketStructure: 'Market Structure',
  trendConfirmation: 'Trend Confirmation',
  volumeAnalysis: 'Volume Analysis',
  momentum: 'Momentum',
  volatility: 'Volatility',
  candlestickPatterns: 'Candlestick Patterns',
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round(v: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function finiteOr(v: number | null | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export interface CalibrationObservation {
  predictedProbPct: number; // 0..100
  actualWin: boolean;
}

const CALIBRATION_BIN_DEFS: ReadonlyArray<{ range: string; min: number; max: number }> = [
  { range: '50-59%', min: 50, max: 59.999 },
  { range: '60-69%', min: 60, max: 69.999 },
  { range: '70-79%', min: 70, max: 79.999 },
  { range: '80-89%', min: 80, max: 89.999 },
  { range: '90-100%', min: 90, max: 100.001 },
];

/**
 * Builds empirical out-of-sample confidence calibration buckets and shrinks raw model
 * probabilities toward observed OOS hit rates via Beta shrinkage (no fabricated confidence).
 */
export function buildConfidenceCalibrationReport(
  rawConfidence: number,
  oosObservations: CalibrationObservation[],
  lastRecalibratedAtBar: number
): ConfidenceCalibrationReport {
  const safeRaw = clamp(finiteOr(rawConfidence, 50), 15, 95);
  const cleanObs = oosObservations.filter(
    (o) => typeof o.predictedProbPct === 'number' && Number.isFinite(o.predictedProbPct)
  );

  const buckets: ConfidenceCalibrationBucket[] = CALIBRATION_BIN_DEFS.map((def) => ({
    range: def.range,
    minProb: def.min,
    maxProb: def.max === 100.001 ? 100 : Math.floor(def.max),
    samples: 0,
    wins: 0,
    empiricalWinRate: 0,
    meanPredictedProb: Number(((def.min + Math.min(100, def.max)) / 2).toFixed(1)),
    calibrationErrorPct: 0,
  }));

  const predSumPerBucket = new Array<number>(buckets.length).fill(0);
  let totalWins = 0;
  let brierSum = 0;

  for (const obs of cleanObs) {
    const p = clamp(obs.predictedProbPct, 0, 100);
    const y = obs.actualWin ? 1 : 0;
    if (obs.actualWin) totalWins++;
    brierSum += (p / 100 - y) ** 2;

    if (p >= 50) {
      let bIdx = buckets.findIndex((b) => p >= b.minProb && p <= (b.maxProb === 100 ? 100.001 : b.maxProb + 0.999));
      if (bIdx === -1) bIdx = buckets.length - 1;
      buckets[bIdx].samples++;
      if (obs.actualWin) buckets[bIdx].wins++;
      predSumPerBucket[bIdx] += p;
    }
  }

  let bucketedTotal = 0;
  let weightedEce = 0;

  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    if (b.samples > 0) {
      b.empiricalWinRate = round((b.wins / b.samples) * 100, 1);
      b.meanPredictedProb = round(predSumPerBucket[i] / b.samples, 1);
      b.calibrationErrorPct = round(Math.abs(b.meanPredictedProb - b.empiricalWinRate), 1);
      bucketedTotal += b.samples;
      weightedEce += b.samples * b.calibrationErrorPct;
    } else {
      b.empiricalWinRate = 0;
      b.calibrationErrorPct = 0;
    }
  }

  const ecePct = bucketedTotal > 0 ? round(weightedEce / bucketedTotal, 2) : 0;
  const brierScore = cleanObs.length > 0 ? round(brierSum / cleanObs.length, 3) : 0.25;
  const globalWinRate = cleanObs.length > 0 ? totalWins / cleanObs.length : 0.5;

  let calibratedConfidence = Math.round(safeRaw);
  if (cleanObs.length >= 8 && safeRaw >= 50) {
    let targetIdx = buckets.findIndex(
      (b) => safeRaw >= b.minProb && safeRaw <= (b.maxProb === 100 ? 100.001 : b.maxProb + 0.999)
    );
    if (targetIdx === -1) targetIdx = buckets.length - 1;
    const tb = buckets[targetIdx];

    // Pool immediate neighbor bins gently if the exact bin is sparse (< 4 samples)
    let effSamples = tb.samples;
    let effWins = tb.wins;
    if (effSamples < 4) {
      for (const offset of [-1, 1]) {
        const nb = buckets[targetIdx + offset];
        if (nb && nb.samples > 0) {
          effSamples += nb.samples * 0.45;
          effWins += nb.wins * 0.45;
        }
      }
    }

    if (effSamples > 0) {
      const priorStrength = 8;
      const priorProb = clamp(0.62 * (safeRaw / 100) + 0.38 * globalWinRate, 0.25, 0.92);
      const posteriorProb = (effWins + priorStrength * priorProb) / (effSamples + priorStrength);
      // Empirical-anchored shrinkage keeps confidence strictly bounded [25, 95]
      const blended = 0.45 * (safeRaw / 100) + 0.55 * posteriorProb;
      calibratedConfidence = Math.round(clamp(blended * 100, 25, 95));
    }
  }

  const reliabilityLabel: ConfidenceCalibrationReport['reliabilityLabel'] =
    cleanObs.length < 12
      ? 'WARMUP'
      : ecePct <= 6.5 && brierScore <= 0.22
      ? 'HIGH'
      : ecePct <= 13 && brierScore <= 0.27
      ? 'MODERATE'
      : 'LOW';

  return {
    enabled: cleanObs.length >= 8,
    calibratedConfidence,
    rawConfidence: Math.round(safeRaw),
    oosSamples: cleanObs.length,
    expectedCalibrationErrorPct: ecePct,
    brierScore,
    reliabilityLabel,
    buckets,
    lastRecalibratedAtBar,
  };
}

export function resolveHorizonBarsCount(holdDays: number, timeframe: Timeframe, market: MarketType): number {
  const d = Number.isFinite(holdDays) ? Math.max(0, Math.min(365, Math.round(holdDays))) : 14;
  if (timeframe === '1m') return d === 0 ? 120 : clamp(d * 390, 60, 390);
  if (timeframe === '5m') return d === 0 ? 60 : clamp(d * 78, 24, 240);
  if (timeframe === '15m') {
    if (d === 0) return market === 'crypto' ? 48 : 26;
    return clamp(Math.round(d * 26), 12, 180);
  }
  if (timeframe === '30m') return d === 0 ? 13 : clamp(Math.round(d * 13), 8, 120);
  if (timeframe === '1h') return clamp(Math.round(Math.max(1, d) * (market === 'crypto' ? 24 : 6.5)), 6, 96);
  if (timeframe === '4h') return clamp(Math.round(Math.max(1, d) * (market === 'crypto' ? 6 : 2)), 4, 60);
  return clamp(Math.round(Math.max(1, d) * (market === 'stocks' ? 0.72 : 1)), 2, 120);
}

export function formatHorizonLabel(holdDays: number): string {
  const d = Number.isFinite(holdDays) ? Math.max(0, Math.min(365, Math.round(holdDays))) : 14;
  if (d === 0) return 'Same Day';
  return `${d} ${d === 1 ? 'Day' : 'Days'}`;
}

export interface CalibratedMoveInput {
  candles: OHLCV[];
  endIdx: number;
  price: number;
  atr: number;
  timeframe: Timeframe;
  market: MarketType;
  holdDays: number;
  efficiencyRatio: number;
  relVol: number;
  regime?: RegimeAnalysis;
  weightedCompositeScore?: number;
  direction: 'BUY' | 'SELL' | 'NO TRADE';
  convictionProbPct: number;
  tp1Pct: number | null;
  tp2Pct: number | null;
  slPct: number | null;
  avgDailyDollarVolume?: number;
}

/**
 * Predicts expected horizon percentage move separated from structural Potential Max Move (TP2),
 * Downside Risk (SL), Probability of Target, and causal historical Prediction MAE.
 */
export function predictHorizonCalibratedMove(input: CalibratedMoveInput): ProjectedMoveBreakdown {
  const {
    candles,
    endIdx,
    price,
    atr,
    timeframe,
    market,
    holdDays,
    efficiencyRatio,
    relVol,
    regime,
    weightedCompositeScore = 0,
    direction,
    convictionProbPct,
    tp1Pct,
    tp2Pct,
    slPct,
    avgDailyDollarVolume,
  } = input;

  const safePrice = price > 0 ? price : 1;
  const safeAtr = atr > 0 ? atr : safePrice * 0.015;
  const atrPct = (safeAtr / safePrice) * 100;
  const horizonBars = resolveHorizonBarsCount(holdDays, timeframe, market);
  const effHorizonBars = Math.min(horizonBars, Math.max(2, Math.floor(endIdx * 0.35)));
  const roundTripCost = getRoundTripTransactionCostPct(market, avgDailyDollarVolume);

  // Measure empirical realized horizon moves strictly from bars <= endIdx
  const realizedAbsMoves: number[] = [];
  const evalErrors: number[] = [];
  const signedBiasResiduals: number[] = [];

  const minHistStart = Math.max(20, endIdx - 140);
  const maxHistEnd = endIdx - effHorizonBars;

  // Baseline causal ATR-horizon predictor helper used to compute causal historical MAE
  const baselineMagnitudeAt = (idx: number): number => {
    const barClose = candles[idx]?.close ?? safePrice;
    const prevClose = candles[Math.max(0, idx - 14)]?.close ?? barClose;
    const localBarRange = Math.max(
      ((candles[idx]?.high ?? barClose) - (candles[idx]?.low ?? barClose)) / Math.max(barClose, 1e-8) * 100,
      atrPct * 0.65
    );
    const volAnchor = 0.55 * atrPct + 0.45 * localBarRange;
    const momentumDrift = clamp(Math.abs(barClose - prevClose) / Math.max(prevClose, 1e-8), 0, 0.25);
    return volAnchor * Math.pow(effHorizonBars, 0.56) * (0.68 + 0.45 * momentumDrift);
  };

  for (let b = minHistStart; b <= maxHistEnd; b++) {
    const startC = candles[b]?.close;
    const endC = candles[b + effHorizonBars]?.close;
    if (!startC || !endC || startC <= 0 || endC <= 0) continue;
    const actualAbsPct = (Math.abs(endC - startC) / startC) * 100;
    realizedAbsMoves.push(actualAbsPct);

    const predAbsPct = baselineMagnitudeAt(b);
    evalErrors.push(Math.abs(actualAbsPct - predAbsPct));
    signedBiasResiduals.push(actualAbsPct - predAbsPct);
  }

  let empiricalMedianMovePct = atrPct * Math.pow(effHorizonBars, 0.54) * 0.78;
  let empiricalUpper85Pct = empiricalMedianMovePct * 1.65;

  if (realizedAbsMoves.length >= 6) {
    const sorted = [...realizedAbsMoves].sort((a, b) => a - b);
    empiricalMedianMovePct = sorted[Math.floor(sorted.length * 0.55)];
    empiricalUpper85Pct = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.85))];
  }

  const predictionMaePct =
    evalErrors.length >= 5
      ? round(evalErrors.reduce((a, b) => a + b, 0) / evalErrors.length, 2)
      : null;

  const historicalBiasPct =
    signedBiasResiduals.length >= 5
      ? round(signedBiasResiduals.reduce((a, b) => a + b, 0) / signedBiasResiduals.length, 2)
      : null;

  // Blend ATR projection + causal empirical quantile + bounded causal residual bias
  const erFactor = 0.72 + clamp(efficiencyRatio, 0, 1) * 0.48;
  const volExpand = relVol >= 1.3 ? 1.07 : relVol <= 0.75 ? 0.9 : 1.0;
  const squeezeExpand = regime?.ttmSqueeze ? 1.08 : 1.0;
  const choppyDamp = regime?.coarseRegime === 'CHOPPY / RANGE' ? 0.8 : 1.0;
  const compositeMag = 0.74 + 0.34 * clamp(Math.abs(weightedCompositeScore), 0, 1);

  const structuralAtrEst = atrPct * Math.pow(horizonBars, 0.54) * erFactor * 0.78;
  let rawGrossMove = 0.45 * structuralAtrEst + 0.55 * empiricalMedianMovePct;
  if (historicalBiasPct !== null) {
    rawGrossMove += clamp(historicalBiasPct * 0.35, -0.25 * rawGrossMove, 0.2 * rawGrossMove);
  }
  rawGrossMove *= volExpand * squeezeExpand * choppyDamp * compositeMag;

  // Scale conservatively by conviction probability
  const probScale = clamp(0.55 + (clamp(convictionProbPct, 35, 95) / 100) * 0.52, 0.55, 1.05);
  let netExpected = Math.max(0, rawGrossMove * probScale - roundTripCost);

  const potentialMaxRaw =
    tp2Pct !== null && Number.isFinite(tp2Pct) && tp2Pct > 0
      ? round(tp2Pct, 2)
      : round(Math.max(empiricalUpper85Pct, rawGrossMove * 1.45), 2);

  if (holdDays <= 21 && tp1Pct !== null && Number.isFinite(tp1Pct) && tp1Pct > 0) {
    netExpected = Math.min(netExpected, tp1Pct * 0.98);
  }
  if (potentialMaxRaw > 0) {
    netExpected = Math.min(netExpected, potentialMaxRaw * 0.92);
  }

  const expectedMovePct = direction === 'NO TRADE' ? 0 : round(Math.max(0, netExpected), 2);
  const downsideRiskPct =
    direction === 'NO TRADE'
      ? null
      : slPct !== null && Number.isFinite(slPct) && slPct > 0
      ? round(slPct, 2)
      : round(Math.max(atrPct * 1.4, roundTripCost * 2), 2);

  // Calibrated probability of reaching target considers empirical conviction and hurdle R:R ratio
  let probTarget = 0;
  if (direction !== 'NO TRADE' && expectedMovePct > 0) {
    const targetRef = tp1Pct !== null && tp1Pct > 0 ? tp1Pct : expectedMovePct;
    const slRef = downsideRiskPct ?? atrPct * 1.5;
    const difficultyRatio = slRef > 0 ? targetRef / Math.max(slRef, 0.2) : 1.8;
    const distanceFactor = clamp(1.06 - (difficultyRatio - 1.5) * 0.08, 0.62, 1.06);
    probTarget = Math.round(clamp(convictionProbPct * distanceFactor, 18, 92));
  }

  return {
    expectedMovePct,
    potentialMaxMovePct: direction === 'NO TRADE' ? null : potentialMaxRaw,
    tp1MovePct: direction === 'NO TRADE' || tp1Pct === null ? null : round(tp1Pct, 2),
    downsideRiskPct,
    probabilityOfTargetPct: probTarget,
    predictionMaePct,
    historicalBiasPct,
    horizonDays: holdDays,
    horizonLabel: formatHorizonLabel(holdDays),
  };
}

export interface SelfLearningInput {
  candles: OHLCV[];
  rows: IndicatorRow[];
  hasRealVolume: boolean;
  market: MarketType;
  timeframe: Timeframe;
  tradeStyle: TradeStyle;
  holdDays: number;
  endIdx: number;
  avgDailyDollarVolume?: number;
}

export interface SelfLearningResult {
  report: SelfLearningReport;
  adoptedWeights: Record<IndicatorWeightCategory, number>;
  weightsSource: 'prior' | 'causally_tuned' | 'rolled_back';
  adjustments: Record<IndicatorWeightCategory, number>;
}

/**
 * Chronological Train -> Validation -> Untouched Holdout Test loop:
 * Learns weight & gate refinements on Train, verifies on unseen Validation (rolling back
 * automatically on any degradation), and measures final untouched Holdout Test performance ONCE.
 */
export function runSelfLearningValidation(input: SelfLearningInput): SelfLearningResult {
  const {
    candles,
    rows,
    hasRealVolume,
    market,
    timeframe,
    holdDays,
    endIdx,
    avgDailyDollarVolume,
  } = input;

  const zeroAdj: Record<IndicatorWeightCategory, number> = {
    marketStructure: 0,
    trendConfirmation: 0,
    volumeAnalysis: 0,
    momentum: 0,
    volatility: 0,
    candlestickPatterns: 0,
  };

  const horizonBars = clamp(resolveHorizonBarsCount(holdDays, timeframe, market), 3, 10);
  const startBar = Math.min(35, Math.max(15, Math.floor((endIdx + 1) * 0.16)));
  const maxEvalBar = endIdx - horizonBars;
  const usableBars = maxEvalBar - startBar + 1;

  const roundTripFrac = getRoundTripTransactionCostPct(market, avgDailyDollarVolume) / 100;

  if (usableBars < 42) {
    return {
      adoptedWeights: { ...BASE_INDICATOR_WEIGHTS },
      weightsSource: 'prior',
      adjustments: zeroAdj,
      report: {
        splitSummary: { trainBars: 0, validationBars: 0, holdoutTestBars: 0 },
        errorAttribution: {
          topWeakCategory: 'Insufficient history',
          falseBreakoutRatePct: 0,
          trendErrorRatePct: 0,
          notes: ['Requires >= 42 post-warmup bars for purged Train / Validation / Holdout split.'],
        },
        iterations: [],
        adoptedAdjustments: false,
        validationMetrics: { signals: 0, winRate: 0, maePct: 0, expectancyPct: 0 },
        holdoutTestMetrics: {
          signals: 0,
          executableTrades: 0,
          winRate: 0,
          directionalAccuracy: 0,
          netAfterCostAccuracy: 0,
          maePct: 0,
          expectancyPct: 0,
          note: 'Insufficient historical bars for untouched holdout test.',
        },
      },
    };
  }

  // Strictly purged chronological split: Train (~50%) | gap | Validation (~25%) | gap | Untouched Holdout (~25%)
  const trainLen = Math.floor(usableBars * 0.48);
  const trainStart = startBar;
  const trainEnd = trainStart + trainLen - 1;
  const valStart = trainEnd + horizonBars + 1;
  const remainingAfterValStart = maxEvalBar - valStart + 1;
  const valLen = Math.max(8, Math.floor(remainingAfterValStart * 0.48));
  const valEnd = Math.min(maxEvalBar, valStart + valLen - 1);
  const holdStart = valEnd + horizonBars + 1;
  const holdEnd = maxEvalBar;

  const evaluateWindow = (
    from: number,
    to: number,
    wPrior: Record<IndicatorWeightCategory, number>,
    minThreshold: number
  ) => {
    let signals = 0;
    let wins = 0;
    let netWins = 0;
    let sumNetPct = 0;
    let sumMae = 0;
    let falseBreakouts = 0;
    let breakoutsTotal = 0;
    let trendErrors = 0;
    let trendTotal = 0;

    const catWins: Record<IndicatorWeightCategory, number> = { ...zeroAdj };
    const catCount: Record<IndicatorWeightCategory, number> = { ...zeroAdj };

    if (from > to) {
      return {
        signals: 0,
        winRate: 0,
        netWinRate: 0,
        maePct: 0,
        expectancyPct: 0,
        falseBreakoutRatePct: 0,
        trendErrorRatePct: 0,
        catWins,
        catCount,
      };
    }

    for (let b = from; b <= to; b++) {
      const row = rows[b];
      const nextEntry = candles[b + 1]?.open;
      const horizonClose = candles[b + horizonBars]?.close;
      if (!row || !nextEntry || !horizonClose || nextEntry <= 0 || horizonClose <= 0) continue;

      const condition = classifyAdaptiveMarketCondition(row);
      const weights = getAdaptiveWeightsForCondition(condition, hasRealVolume, wPrior);
      const { scores } = computeCategoryScoresAt(b, rows, candles, hasRealVolume);

      let comp = 0;
      for (const cat of CATEGORIES) {
        comp += weights[cat] * scores[cat].deduplicated;
      }

      const rawRet = (horizonClose - nextEntry) / nextEntry;
      const absActualPct = Math.abs(rawRet) * 100;
      const atr = row.atr && row.atr > 0 ? row.atr : Math.max(row.high - row.low, nextEntry * 0.01);
      const projAbsPct = ((atr / nextEntry) * 100) * Math.pow(horizonBars, 0.54) * (0.72 + Math.abs(comp) * 0.35);

      for (const cat of CATEGORIES) {
        const s = scores[cat].deduplicated;
        if (Math.abs(s) >= 0.16 && Math.abs(rawRet) > 0.001) {
          catCount[cat]++;
          if (Math.sign(s) === Math.sign(rawRet)) catWins[cat]++;
        }
      }

      const e200 = row.emaSlow ?? row.emaMid ?? row.close;
      const dist200 = atr > 0 ? (row.close - e200) / atr : 0;
      let erBar = 0.4;
      if (b >= 10) {
        let path = 0;
        for (let k = b - 9; k <= b; k++) {
          path += Math.abs(candles[k].close - candles[k - 1].close);
        }
        erBar = path > 1e-8 ? Math.abs(candles[b].close - candles[b - 10].close) / path : 0;
      }

      if (Math.abs(comp) < minThreshold) continue;
      if (comp > 0 && dist200 > 3.2) continue;
      if (comp < 0 && (dist200 < -2.9 || (row.close < e200 && (row.rsi ?? 50) > 52))) continue;
      if (erBar < 0.22 && !row.ttmSqueeze) continue;
      const isBuy = comp > 0;
      const dirRet = isBuy ? rawRet : -rawRet;
      const netRet = dirRet - roundTripFrac;

      signals++;
      if (dirRet > 0) wins++;
      if (netRet > 0) netWins++;
      sumNetPct += netRet * 100;
      sumMae += Math.abs(absActualPct - projAbsPct);

      if ((isBuy && row.brkUp) || (!isBuy && row.brkDn)) {
        breakoutsTotal++;
        if (netRet <= 0) falseBreakouts++;
      }
      if (Math.abs(scores.trendConfirmation.deduplicated) >= 0.25) {
        trendTotal++;
        if (Math.sign(scores.trendConfirmation.deduplicated) !== Math.sign(rawRet)) {
          trendErrors++;
        }
      }
    }

    return {
      signals,
      winRate: signals > 0 ? round((wins / signals) * 100, 1) : 0,
      netWinRate: signals > 0 ? round((netWins / signals) * 100, 1) : 0,
      maePct: signals > 0 ? round(sumMae / signals, 2) : 0,
      expectancyPct: signals > 0 ? round(sumNetPct / signals, 2) : 0,
      falseBreakoutRatePct: breakoutsTotal > 0 ? round((falseBreakouts / breakoutsTotal) * 100, 1) : 0,
      trendErrorRatePct: trendTotal > 0 ? round((trendErrors / trendTotal) * 100, 1) : 0,
      catWins,
      catCount,
    };
  };

  // Baseline evaluation on Train & unseen Validation
  let activeWeights: Record<IndicatorWeightCategory, number> = { ...BASE_INDICATOR_WEIGHTS };
  let activeThreshold = 0.14;
  const trainBase = evaluateWindow(trainStart, trainEnd, activeWeights, activeThreshold);
  let valCurrent = evaluateWindow(valStart, valEnd, activeWeights, activeThreshold);

  // Attribute errors solely on Train split
  let worstCat: IndicatorWeightCategory = 'candlestickPatterns';
  let worstWinRate = 1.0;
  for (const cat of CATEGORIES) {
    const cnt = trainBase.catCount[cat];
    if (cnt >= 5) {
      const wr = trainBase.catWins[cat] / cnt;
      if (wr < worstWinRate) {
        worstWinRate = wr;
        worstCat = cat;
      }
    }
  }

  const notes: string[] = [];
  if (trainBase.catCount[worstCat] >= 5) {
    notes.push(`${CATEGORY_DISPLAY[worstCat]} posted lowest train hit rate (${round(worstWinRate * 100, 1)}%).`);
  }
  if (trainBase.falseBreakoutRatePct > 35) {
    notes.push(`Breakout rejection rate elevated at ${trainBase.falseBreakoutRatePct}% in train sample.`);
  }
  if (trainBase.trendErrorRatePct > 40) {
    notes.push(`Trend-indicator counter-moves accounted for ${trainBase.trendErrorRatePct}% of directional misses.`);
  }
  if (notes.length === 0) {
    notes.push('No dominant single-category failure mode detected in training split.');
  }

  const iterations: SelfLearningIteration[] = [];
  let adoptedAny = false;

  // Iteration 1: Category Weight Refinement via Train Bayesian Shrinkage -> verified on unseen Validation
  const proposedWeightsRaw: Record<IndicatorWeightCategory, number> = { ...BASE_INDICATOR_WEIGHTS };
  for (const cat of CATEGORIES) {
    if (!hasRealVolume && cat === 'volumeAnalysis') continue;
    const cnt = trainBase.catCount[cat];
    if (cnt >= 8) {
      const wr = trainBase.catWins[cat] / cnt;
      const shrink = cnt / (cnt + 22);
      const scale = clamp(1 + (wr - 0.5) * 1.35 * shrink, 0.72, 1.35);
      proposedWeightsRaw[cat] = BASE_INDICATOR_WEIGHTS[cat] * scale;
    }
  }
  const candWeights = normalizeWeightMap(proposedWeightsRaw);

  if (valEnd - valStart >= 6) {
    const valIter1 = evaluateWindow(valStart, valEnd, candWeights, activeThreshold);
    const iter1Adopted =
      valIter1.signals >= 4 &&
      ((valIter1.winRate >= valCurrent.winRate + 0.8 && valIter1.maePct <= valCurrent.maePct + 0.35) ||
        (valIter1.maePct <= valCurrent.maePct - 0.15 && valIter1.winRate >= valCurrent.winRate - 0.5)) &&
      valIter1.expectancyPct >= valCurrent.expectancyPct - 0.15;

    iterations.push({
      iteration: 1,
      proposedChange: `Train shrinkage weights (dampen ${CATEGORY_DISPLAY[worstCat]})`,
      validationWinRateBefore: valCurrent.winRate,
      validationWinRateAfter: valIter1.winRate,
      validationMaeBefore: valCurrent.maePct,
      validationMaeAfter: valIter1.maePct,
      adopted: iter1Adopted,
      reason: iter1Adopted
        ? `Adopted: validation win rate ${valCurrent.winRate}% → ${valIter1.winRate}% (MAE ${valIter1.maePct}%).`
        : `Rolled back: validation did not improve (${valCurrent.winRate}% → ${valIter1.winRate}%).`,
    });

    if (iter1Adopted) {
      activeWeights = candWeights;
      valCurrent = valIter1;
      adoptedAny = true;
    }
  }

  // Iteration 2: Entry Threshold Refinement when false breakouts or noise dominate Train
  const candThreshold = trainBase.falseBreakoutRatePct > 35 || trainBase.trendErrorRatePct > 40 ? 0.19 : 0.16;
  if (valEnd - valStart >= 6) {
    const valIter2 = evaluateWindow(valStart, valEnd, activeWeights, candThreshold);
    const iter2Adopted =
      valIter2.signals >= 4 &&
      valIter2.winRate >= valCurrent.winRate + 1.0 &&
      valIter2.expectancyPct > valCurrent.expectancyPct;

    iterations.push({
      iteration: 2,
      proposedChange: `Raise composite gate threshold (${activeThreshold.toFixed(2)} → ${candThreshold.toFixed(2)})`,
      validationWinRateBefore: valCurrent.winRate,
      validationWinRateAfter: valIter2.winRate,
      validationMaeBefore: valCurrent.maePct,
      validationMaeAfter: valIter2.maePct,
      adopted: iter2Adopted,
      reason: iter2Adopted
        ? `Adopted: reduced noisy entries, lifting validation expectancy to ${valIter2.expectancyPct}%.`
        : `Rolled back: stricter threshold did not improve unseen validation expectancy.`,
    });

    if (iter2Adopted) {
      activeThreshold = candThreshold;
      valCurrent = valIter2;
      adoptedAny = true;
    }
  }

  // Evaluate ONCE on Untouched Holdout Test split (completely sealed from training & validation decisions)
  const holdoutEval =
    holdEnd >= holdStart
      ? evaluateWindow(holdStart, holdEnd, activeWeights, activeThreshold)
      : {
          signals: 0,
          winRate: 0,
          netWinRate: 0,
          maePct: 0,
          expectancyPct: 0,
          falseBreakoutRatePct: 0,
          trendErrorRatePct: 0,
        };

  const adjustments = { ...zeroAdj };
  if (adoptedAny) {
    for (const cat of CATEGORIES) {
      adjustments[cat] = round(activeWeights[cat] - BASE_INDICATOR_WEIGHTS[cat], 4);
    }
  }

  const weightsSource: SelfLearningResult['weightsSource'] = adoptedAny
    ? 'causally_tuned'
    : iterations.length > 0
    ? 'rolled_back'
    : 'prior';

  return {
    adoptedWeights: activeWeights,
    weightsSource,
    adjustments,
    report: {
      splitSummary: {
        trainBars: Math.max(0, trainEnd - trainStart + 1),
        validationBars: Math.max(0, valEnd - valStart + 1),
        holdoutTestBars: Math.max(0, holdEnd - holdStart + 1),
      },
      errorAttribution: {
        topWeakCategory: CATEGORY_DISPLAY[worstCat],
        falseBreakoutRatePct: trainBase.falseBreakoutRatePct,
        trendErrorRatePct: trainBase.trendErrorRatePct,
        notes,
      },
      iterations,
      adoptedAdjustments: adoptedAny,
      validationMetrics: {
        signals: valCurrent.signals,
        winRate: valCurrent.winRate,
        maePct: valCurrent.maePct,
        expectancyPct: valCurrent.expectancyPct,
      },
      holdoutTestMetrics: {
        signals: holdoutEval.signals,
        executableTrades: holdoutEval.signals,
        winRate: holdoutEval.netWinRate,
        directionalAccuracy: holdoutEval.winRate,
        netAfterCostAccuracy: holdoutEval.netWinRate,
        maePct: holdoutEval.maePct,
        expectancyPct: holdoutEval.expectancyPct,
        note:
          holdoutEval.signals >= 4
            ? 'Evaluated once on chronological final holdout slice untouched during weight fitting.'
            : 'Few qualifying signals fired inside untouched holdout window.',
      },
    },
  };
}
