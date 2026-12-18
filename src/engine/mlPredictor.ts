import {
  ConfidenceCalibrationReport,
  FeatureImportanceItem,
  FibLevels,
  IndicatorRow,
  MarketStructureAnalysis,
  MarketType,
  MLPredictionMetrics,
  MTFAnalysis,
  OHLCV,
  RegimeAnalysis,
  SignalProbabilities,
  TradeStyle,
  VolumeProfileResult,
} from '../types/market';
import { getRoundTripTransactionCostPct } from './falseSignalFilter';
import { buildConfidenceCalibrationReport, CalibrationObservation } from './calibrationEngine';
import { compute52wAndMomentumAt } from './marketContext';

/**
 * These are engineered feature groups, not mathematically orthogonal features.
 * In particular, several groups deliberately reuse trend and momentum inputs.
 */
export const FEATURE_NAMES = [
  'Trend Stack, VWAP & Supertrend',
  'ADX Directional Spread',
  'MACD, Contextual RSI & Acceleration',
  'Volume Pressure & OBV Flow',
  'Market Structure (BOS/ChoCH)',
  'Multi-Timeframe Alignment',
  'S/R & Fib/VP Location',
  'Volatility & Squeeze Release',
  'Entry Timing (Anti-Chase)',
  'Cost-Adjusted Edge',
  '52-Week High Proximity',
  '12-1 Momentum',
] as const;

export const FEATURE_COUNT = 12;

export interface OrthogonalFeatureVector {
  features: Float64Array;
  buyScore: number;
  sellScore: number;
  noTradeScore: number;
  supportingEvidence: string[];
  conflictingEvidence: string[];
}

const HORIZON = 10;
const EMBARGO = 2;
const THRESHOLDS = [-0.55, -0.25, 0, 0.25, 0.55];

function clamp(x: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, x));
}

function finiteOr(value: number | null | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function tanhClamp(x: number): number {
  return Math.tanh(clamp(finiteOr(x, 0), -12, 12));
}

/** RSI is interpreted as a contextual mean-reversion signal at extremes, not a
 * one-way momentum vote: oversold leans bullish and overbought leans bearish.
 * MACD / acceleration retain most of the momentum group's directional influence.
 */
function contextualRsiSignal(rsiValue: number): number {
  const rsi = clamp(finiteOr(rsiValue, 50), 0, 100);
  if (rsi <= 30) return clamp((30 - rsi) / 20, 0, 1);
  if (rsi >= 70) return -clamp((rsi - 70) / 20, 0, 1);
  return clamp((50 - rsi) / 80, -0.15, 0.15);
}

/** Volume pressure combines participation, candle acceptance, and OBV direction.
 * A raw volume spike is not directional by itself.
 */
function volumePressureAt(row: IndicatorRow, prev: IndicatorRow, hasRealVolume: boolean): number {
  if (!hasRealVolume) return 0;
  const rv = Math.max(0, finiteOr(row.relVol, 1));
  const range = Math.max(Math.abs(finiteOr(row.high, row.close) - finiteOr(row.low, row.close)), 1e-8);
  const closeLocation = clamp(((row.close - row.low) / range) * 2 - 1, -1, 1);
  const bodyEfficiency = clamp((row.close - row.open) / range, -1, 1);
  const participation = clamp((rv - 0.75) / 1.25, 0, 1.25);
  const candlePressure = (closeLocation * 0.65 + bodyEfficiency * 0.35) * participation;
  const obv = finiteOr(row.obv, NaN);
  const obvEma = finiteOr(row.obvEma, NaN);
  const prevObv = finiteOr(prev.obv, NaN);
  const obvSlope = Number.isFinite(obv) && Number.isFinite(obvEma) ? Math.sign(obv - obvEma) * 0.35 : 0;
  const obvDirection = Number.isFinite(obv) && Number.isFinite(prevObv) ? Math.sign(obv - prevObv) * 0.15 : 0;
  const buyPct = finiteOr(row.buyVolPct, 50);
  const orderflow = clamp((buyPct - 50) / 50, -1, 1) * 0.45;
  return tanhClamp(obvSlope + obvDirection + orderflow + candlePressure * 0.7);
}

function vwapTrendContribution(row: IndicatorRow, price: number, atr: number): number {
  const vwap = finiteOr(row.vwap, NaN);
  if (!Number.isFinite(vwap) || vwap <= 0 || atr <= 0) return 0;
  return tanhClamp(((price - vwap) / atr) * 0.35) * 0.18;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-clamp(finiteOr(x, 0), -20, 20)));
}

function logit(p: number): number {
  const q = clamp(p, 0.001, 0.999);
  return Math.log(q / (1 - q));
}

/**
 * Round a three-class distribution without producing a negative probability
 * or a total other than 100.
 */
function roundDistribution(buy: number, sell: number, noTrade: number): [number, number, number] {
  const values = [buy, sell, noTrade].map(value => Math.max(0, finiteOr(value, 0)));
  const total = values[0] + values[1] + values[2];
  if (total <= 0) return [0, 0, 100];
  const scaled = values.map(value => (value / total) * 100);
  const rounded = scaled.map(value => Math.floor(value));
  const order = [0, 1, 2].sort((a, b) => (scaled[b] - rounded[b]) - (scaled[a] - rounded[a]));
  let remainder = 100 - rounded[0] - rounded[1] - rounded[2];
  for (let i = 0; remainder > 0; i++, remainder--) rounded[order[i % 3]]++;
  return [rounded[0], rounded[1], rounded[2]];
}

/**
 * Heuristic live feature vector. The caller must provide structure, regime,
 * MTF, Fib and volume-profile values computed as of bar i, not from the future.
 * This richer vector is used for heuristic scores, not as the ML model input.
 */
export function extractOrthogonalFeaturesAt(
  i: number,
  rows: IndicatorRow[],
  candles: OHLCV[],
  mtf: MTFAnalysis,
  structure: MarketStructureAnalysis,
  regime: RegimeAnalysis,
  inFib: boolean,
  inVa: boolean,
  hasRealVolume: boolean,
  market: MarketType,
  tradeStyle: TradeStyle,
  efficiencyRatio: number,
  fib?: FibLevels | null,
  vp?: VolumeProfileResult | null,
  enable52wAndMomentum12_1: boolean = true
): OrthogonalFeatureVector {
  if (!Number.isInteger(i) || i < 0 || i >= rows.length || i >= candles.length) {
    throw new RangeError('i must reference an existing indicator row and candle');
  }
  // Reserved for future style-specific scoring. Keeping the public API unchanged.
  void tradeStyle;

  const row = rows[i];
  const prev = i > 0 ? rows[i - 1] : row;
  const price = finiteOr(row.close, 0);
  const fallbackAtr = Math.max(finiteOr(row.high, price) - finiteOr(row.low, price), Math.abs(price) * 0.01, 1e-6);
  const atr = finiteOr(row.atr, fallbackAtr);
  const safeAtr = atr > 0 ? atr : fallbackAtr;
  const e9 = finiteOr(row.ema9, finiteOr(row.emaFast, price));
  const e21 = finiteOr(row.emaFast, price);
  const e50 = finiteOr(row.emaMid, e21);
  const e200 = finiteOr(row.emaSlow, e50);
  const prevE21 = finiteOr(prev.emaFast, e21);
  const rsi = finiteOr(row.rsi, 50);

  const emaSpread = ((e9 - e21) * 0.4 + (e21 - e50) * 0.35 + (e50 - e200) * 0.25) / safeAtr;
  const emaSlope = ((e21 - prevE21) / safeAtr) * 3;
  const supertrend = row.supertrendBull == null ? 0 : row.supertrendBull ? 0.4 : -0.4;
  const donM = finiteOr(row.donM, NaN);
  const donTerm = Number.isFinite(donM)
    ? price > donM && e21 >= donM * 0.995 ? 0.35
      : price < donM && e21 <= donM * 1.005 ? -0.35 : 0
    : 0;
  const sma200 = finiteOr(row.sma200, NaN);
  const smaTerm = Number.isFinite(sma200) ? (price > sma200 ? 0.15 : -0.15) : 0;
  const vwapTerm = vwapTrendContribution(row, price, safeAtr);
  const trend = tanhClamp(emaSpread * 0.42 + emaSlope * 0.32 + supertrend + donTerm + smaTerm + vwapTerm);

  const adx = finiteOr(row.adx, 20);
  const plus = finiteOr(row.diPlus, 20);
  const minus = finiteOr(row.diMinus, 20);
  const diSum = plus + minus;
  const adxDir = tanhClamp((diSum > 0 ? (plus - minus) / diSum : 0) *
    (0.4 + 0.9 * clamp((adx - 10) / 30, 0, 1)) * 1.6);

  const hist = finiteOr(row.macdHist, 0);
  const histNorm = clamp((hist / safeAtr) * 3, -1.5, 1.5);
  const rsiTerm = contextualRsiSignal(rsi);
  const stochCross = clamp((finiteOr(row.stochRsiK, 50) - finiteOr(row.stochRsiD, 50)) / 35, -0.5, 0.5);
  const accel = clamp(finiteOr(row.momAccel, 0) / 4, -0.6, 0.6);
  const momentum = tanhClamp(histNorm * 0.50 + rsiTerm * 0.25 + stochCross * 0.20 + accel * 0.35);

  // Reward high participation only when the candle closes with directional pressure;
  // OBV confirms the flow instead of allowing a high-volume doji to vote direction.
  const volume = volumePressureAt(row, prev, hasRealVolume);

  let structureRaw = 0;
  if (structure.swingTrend === 'BULLISH_HH_HL') structureRaw += 0.4;
  else if (structure.swingTrend === 'BEARISH_LH_LL') structureRaw -= 0.4;
  if (structure.bos === 'BULLISH') structureRaw += 0.45;
  else if (structure.bos === 'BEARISH') structureRaw -= 0.45;
  if (structure.choch === 'BULLISH') structureRaw += 0.55;
  else if (structure.choch === 'BEARISH') structureRaw -= 0.55;
  if (structure.liquiditySweep === 'BULLISH_SWEEP') structureRaw += 0.45;
  else if (structure.liquiditySweep === 'BEARISH_SWEEP') structureRaw -= 0.45;
  if (structure.falseBreakout === 'FAILED_BULL_BREAKOUT') structureRaw -= 0.65;
  else if (structure.falseBreakout === 'FAILED_BEAR_BREAKDOWN') structureRaw += 0.65;
  const structureFeature = tanhClamp(structureRaw);
  const mtfFeature = clamp(finiteOr(mtf.agreementScore, 0), -1, 1);

  let locRaw = 0;
  if (structure.inDemandZone) locRaw += 0.5;
  if (structure.inSupplyZone) locRaw -= 0.5;
  if (inFib && inVa) {
    if (trend >= -0.1 || structure.inDemandZone) locRaw += row.close >= row.open ? 0.35 : -0.15;
    else if (trend <= 0.1 || structure.inSupplyZone) locRaw -= row.close <= row.open ? 0.35 : -0.15;
  } else if (inFib) {
    locRaw += trend >= 0 ? 0.2 : -0.2;
  }
  if (vp && !vp.isTickEstimated) {
    if (Math.abs(price - vp.VAL) <= 0.8 * safeAtr && row.close >= row.open) locRaw += 0.35;
    if (Math.abs(price - vp.VAH) <= 0.8 * safeAtr && row.close <= row.open) locRaw -= 0.35;
    if (Math.abs(price - vp.POC) <= 0.65 * safeAtr) locRaw += price >= vp.POC ? 0.2 : -0.2;
  }
  if (fib) {
    const fib50 = fib.levels['50.0'];
    if (Number.isFinite(fib50) && Math.abs(price - fib50) <= 0.6 * safeAtr) {
      locRaw += row.close >= row.open ? 0.2 : -0.2;
    }
  }
  const dist200 = (price - e200) / safeAtr;
  if (dist200 >= -0.4 && dist200 <= 2.6 && rsi >= 44 && rsi <= 68) locRaw += 0.3;
  else if (dist200 > 3.6) locRaw -= clamp((dist200 - 3.4) * 0.22, 0.2, 0.65);
  else if (dist200 <= 0.4 && dist200 >= -2.6 && rsi >= 30 && rsi <= 54) locRaw -= 0.3;
  else if (dist200 < -3.2) locRaw += clamp((-3.0 - dist200) * 0.22, 0.2, 0.65);
  if (structure.distToResistanceAtr != null && structure.distToResistanceAtr < 0.8 && !row.brkUp) locRaw -= 0.35;
  if (structure.distToSupportAtr != null && structure.distToSupportAtr < 0.8 && !row.brkDn) locRaw += 0.35;
  const location = tanhClamp(locRaw);

  let volatilityRaw = 0;
  const relVol = finiteOr(row.relVol, 1);
  if (row.brkUp && (regime.ttmSqueeze || (hasRealVolume && relVol >= 1.15))) volatilityRaw += 0.65;
  if (row.brkDn && (regime.ttmSqueeze || (hasRealVolume && relVol >= 1.15))) volatilityRaw -= 0.65;
  if (regime.ttmSqueeze && !row.brkUp && !row.brkDn) volatilityRaw += trend * 0.25;
  const p = row.patterns;
  const bullCandle = p && (p.bullishEngulfing || p.hammer || p.morningStar || p.piercingLine || p.threeWhiteSoldiers || p.bullishMarubozu);
  const bearCandle = p && (p.bearishEngulfing || p.shootingStar || p.eveningStar || p.darkCloudCover || p.threeBlackCrows || p.bearishMarubozu);
  const obv = finiteOr(row.obv, NaN);
  const obvEma = finiteOr(row.obvEma, NaN);
  const revVolUp = !hasRealVolume || relVol >= 1.15 || (Number.isFinite(obv) && Number.isFinite(obvEma) && obv > obvEma);
  const revVolDown = !hasRealVolume || relVol >= 1.15 || (Number.isFinite(obv) && Number.isFinite(obvEma) && obv < obvEma);
  if (hist > finiteOr(prev.macdHist, 0) && revVolUp && (row.brkUp || structure.choch === 'BULLISH' || bullCandle)) volatilityRaw += 0.4;
  if (hist < finiteOr(prev.macdHist, 0) && revVolDown && (row.brkDn || structure.choch === 'BEARISH' || bearCandle)) volatilityRaw -= 0.4;
  if (regime.detailedRegime === 'UNUSUAL / DISLOCATED') volatilityRaw *= 0.3;
  const volatility = tanhClamp(volatilityRaw);

  const timing = entryTiming(trend, (price - e21) / safeAtr, dist200, rsi, finiteOr(row.roc10, 0));
  const costPct = Math.max(0, finiteOr(getRoundTripTransactionCostPct(market), 0));
  const atrPct = (safeAtr / Math.max(Math.abs(price), 1e-8)) * 100;
  const edgeRatio = costPct > 0 ? clamp((atrPct * 1.4 - costPct) / (costPct * 5), 0, 1) : 1;
  const edge = tanhClamp(tanhClamp(trend * 0.4 + momentum * 0.35 + structureFeature * 0.25) * edgeRatio * 1.3);

  const longMom =
    enable52wAndMomentum12_1
      ? row.distanceFrom52wHigh !== undefined || row.momentum12_1 !== undefined
        ? { distanceFrom52wHigh: row.distanceFrom52wHigh, momentum12_1: row.momentum12_1 }
        : compute52wAndMomentumAt(candles, i)
      : {};
  const high52Prox =
    longMom.distanceFrom52wHigh !== undefined && Number.isFinite(longMom.distanceFrom52wHigh)
      ? tanhClamp((longMom.distanceFrom52wHigh + 0.15) * 6.0)
      : 0;
  const mom12_1Feat =
    longMom.momentum12_1 !== undefined && Number.isFinite(longMom.momentum12_1)
      ? tanhClamp(longMom.momentum12_1 * 3.0)
      : 0;

  const features = new Float64Array([
    trend,
    adxDir,
    momentum,
    volume,
    structureFeature,
    mtfFeature,
    location,
    volatility,
    timing,
    edge,
    high52Prox,
    mom12_1Feat,
  ]);
  const w = regime.weights;
  const weights = [
    w.trend,
    w.trend * 0.45, // ADX/DI confirms the trend; it should not count as a second full trend vote.
    w.momentum * 1.10,
    hasRealVolume ? w.volume * 1.25 : 0,
    w.structure,
    w.mtf,
    w.meanReversion,
    w.structure * 0.55,
    w.meanReversion * 0.75,
    0.08, // Edge is derived partly from trend/momentum/structure; keep it secondary.
    longMom.distanceFrom52wHigh !== undefined ? 0.08 : 0,
    longMom.momentum12_1 !== undefined ? 0.08 : 0,
  ].map(value => Math.max(0, finiteOr(value, 0)));
  let buySum = 0;
  let sellSum = 0;
  let totalWeight = 0;
  for (let f = 0; f < FEATURE_COUNT; f++) {
    totalWeight += weights[f];
    if (features[f] > 0) buySum += features[f] * weights[f];
    else sellSum -= features[f] * weights[f];
  }
  const denom = totalWeight || 1;
  const rawBuy = buySum / denom * 100;
  const rawSell = sellSum / denom * 100;
  const chopPenalty = regime.coarseRegime === 'CHOPPY / RANGE' ? 24
    : finiteOr(efficiencyRatio, 0) < 0.18 ? 16
    : mtf.conflictDetected && !mtf.validatedReversalAllowed ? 12 : 0;
  const buyScore = Math.round(clamp(rawBuy * 1.45 - rawSell * 0.35 - chopPenalty * 0.45, 0, 100));
  const sellScore = Math.round(clamp(rawSell * 1.45 - rawBuy * 0.35 - chopPenalty * 0.45, 0, 100));
  const noTradeScore = Math.round(clamp(17 + finiteOr(w.noTradeBias, 0) * 48 +
    Math.min(rawBuy, rawSell) * 0.6 + chopPenalty - Math.abs(buyScore - sellScore) * 0.35, 5, 95));

  const supportingEvidence: string[] = [];
  const conflictingEvidence: string[] = [];
  const bullLean = buyScore >= sellScore;
  for (let f = 0; f < FEATURE_COUNT; f++) {
    const value = features[f];
    if (Math.abs(value) < 0.18) continue;
    const label = `${FEATURE_NAMES[f]} (${value >= 0 ? '+' : ''}${value.toFixed(2)})`;
    if (bullLean ? value > 0 : value < 0) supportingEvidence.push(label);
    else conflictingEvidence.push(label);
  }
  return { features, buyScore, sellScore, noTradeScore, supportingEvidence, conflictingEvidence };
}

function entryTiming(trend: number, dist21: number, dist200: number, rsi: number, roc10: number = 0): number {
  let timing = 0;
  if (trend > 0.1) {
    if (roc10 >= 9.0 && dist21 >= 1.8 && rsi >= 68) timing = -0.45;
    else if (dist21 >= 0 && dist21 <= 3) timing = dist200 >= -0.5 && dist200 <= 3 ? 0.65 : dist200 > 3.8 ? -0.45 : 0.35;
    else if (dist21 > 3.5 && rsi >= 74) timing = -0.75;
    else if (dist21 < -0.3 && rsi < 42) timing = -0.55;
  } else if (trend < -0.1) {
    if ((roc10 <= -8.0 && dist21 <= -1.6) || (rsi < 36 && dist200 < -2.0)) timing = 0.55;
    else if (dist21 <= 0 && dist21 >= -3) timing = dist200 <= 0.5 && dist200 >= -2.6 ? -0.65 : dist200 < -3.3 ? 0.45 : -0.35;
    else if (dist21 < -3.3 && rsi <= 28) timing = 0.75;
    else if (dist21 > 0.3 && rsi > 58) timing = 0.45;
  }
  return tanhClamp(timing);
}

/**
 * Causal ML feature representation. Features 4-7 are single-timeframe proxies,
 * NOT historical reconstructions of the external structure/MTF/Fib/VP inputs.
 * The same function is used for all training, OOS, and production ML rows.
 * Assumes the supplied indicator rows were themselves calculated causally.
 */
function writeModelFeaturesAt(
  out: Float64Array,
  base: number,
  i: number,
  rows: IndicatorRow[],
  hasRealVolume: boolean,
  market: MarketType,
  candles: OHLCV[] | undefined,
  enable52wAndMomentum12_1: boolean,
  precomputedCostPct: number
): void {
  const r = rows[i];
  const prev = i > 0 ? rows[i - 1] : r;
  const price = finiteOr(r.close, 0);
  const fallbackAtr = Math.max(finiteOr(r.high, price) - finiteOr(r.low, price), Math.abs(price) * 0.01, 1e-6);
  const atr0 = finiteOr(r.atr, fallbackAtr);
  const atr = atr0 > 0 ? atr0 : fallbackAtr;
  const e9 = finiteOr(r.ema9, finiteOr(r.emaFast, price));
  const e21 = finiteOr(r.emaFast, price);
  const e50 = finiteOr(r.emaMid, e21);
  const e200 = finiteOr(r.emaSlow, e50);
  const donM = finiteOr(r.donM, NaN);
  const sma = finiteOr(r.sma200, NaN);
  const st = r.supertrendBull == null ? 0 : r.supertrendBull ? 0.4 : -0.4;
  const don = Number.isFinite(donM) ? price > donM && e21 >= donM * 0.995 ? 0.35 : price < donM && e21 <= donM * 1.005 ? -0.35 : 0 : 0;
  const smaTerm = Number.isFinite(sma) ? price > sma ? 0.15 : -0.15 : 0;
  const spread = ((e9 - e21) * 0.4 + (e21 - e50) * 0.35 + (e50 - e200) * 0.25) / atr;
  const slope = (e21 - finiteOr(prev.emaFast, e21)) / atr * 3;
  const vwapTerm = vwapTrendContribution(r, price, atr);
  const f0 = tanhClamp(spread * 0.42 + slope * 0.32 + st + don + smaTerm + vwapTerm);
  const dp = finiteOr(r.diPlus, 20);
  const dm = finiteOr(r.diMinus, 20);
  const f1 = tanhClamp((dp + dm > 0 ? (dp - dm) / (dp + dm) : 0) *
    (0.4 + 0.9 * clamp((finiteOr(r.adx, 20) - 10) / 30, 0, 1)) * 1.6);
  const rsi = finiteOr(r.rsi, 50);
  const hist = finiteOr(r.macdHist, 0);
  const f2 = tanhClamp(clamp(hist / atr * 3, -1.5, 1.5) * 0.50 +
    contextualRsiSignal(rsi) * 0.25 +
    clamp((finiteOr(r.stochRsiK, 50) - finiteOr(r.stochRsiD, 50)) / 35, -0.5, 0.5) * 0.20 +
    clamp(finiteOr(r.momAccel, 0) / 4, -0.6, 0.6) * 0.35);
  const rv = finiteOr(r.relVol, 1);
  const f3 = volumePressureAt(r, prev, hasRealVolume);
  let structureRaw = r.brkUp ? 0.55 : r.brkDn ? -0.55 : 0;
  if (Number.isFinite(donM)) structureRaw += Math.sign(price - donM) * 0.25;
  if (i >= 10) {
    const p5 = rows[i - 5];
    const p10 = rows[i - 10];
    if (r.high > p5.high && r.low > p5.low && p5.low >= p10.low) structureRaw += 0.3;
    else if (r.high < p5.high && r.low < p5.low && p5.high <= p10.high) structureRaw -= 0.3;
  }
  const f4 = tanhClamp(structureRaw);
  const f5 = tanhClamp((e21 - e50) / atr * 0.25 + (e50 - e200) / atr * 0.35 + Math.sign(price - e200) * 0.25);
  const dist200 = (price - e200) / atr;
  let locRaw = 0;
  const upper = finiteOr(r.donU, NaN);
  const lower = finiteOr(r.donL, NaN);
  if (Number.isFinite(upper) && Number.isFinite(lower) && upper > lower) {
    const pos = (price - lower) / (upper - lower);
    const srBias = dist200 >= -0.4 && dist200 <= 2.6 && rsi >= 44 && rsi <= 68 ? 0.3
      : dist200 <= 0.4 && dist200 >= -2.6 && rsi >= 30 && rsi <= 54 ? -0.3 : 0;
    locRaw = (0.5 - pos) * 0.75 + srBias + (r.brkUp ? 0.3 : r.brkDn ? -0.3 : 0);
  } else locRaw = finiteOr(r.bbZ, 0) * -0.3;
  const f6 = tanhClamp(locRaw);
  let volRaw = r.brkUp ? 0.6 : r.brkDn ? -0.6 : 0;
  if (r.ttmSqueeze && !r.brkUp && !r.brkDn) volRaw += 0.25 * f0;
  const volOK = !hasRealVolume || rv >= 1.15;
  if (hist > finiteOr(prev.macdHist, 0) && volOK && r.close > r.open) volRaw += 0.3;
  else if (hist < finiteOr(prev.macdHist, 0) && volOK && r.close < r.open) volRaw -= 0.3;
  const f7 = tanhClamp(volRaw);
  const f8 = entryTiming(f0, (price - e21) / atr, dist200, rsi, finiteOr(r.roc10, 0));
  const atrPct = atr / Math.max(Math.abs(price), 1e-8) * 100;
  const edgeRatio = precomputedCostPct > 0 ? clamp((atrPct * 1.4 - precomputedCostPct) / (precomputedCostPct * 5), 0, 1) : 1;
  const f9 = tanhClamp(tanhClamp(f0 * 0.4 + f2 * 0.35 + f4 * 0.25) * edgeRatio * 1.3);
  let f10 = 0;
  let f11 = 0;
  if (enable52wAndMomentum12_1) {
    const hasInline = r.distanceFrom52wHigh !== undefined || r.momentum12_1 !== undefined;
    const d52 = hasInline ? r.distanceFrom52wHigh : candles ? compute52wAndMomentumAt(candles, i).distanceFrom52wHigh : undefined;
    const m12 = hasInline ? r.momentum12_1 : candles ? compute52wAndMomentumAt(candles, i).momentum12_1 : undefined;
    if (d52 !== undefined && Number.isFinite(d52)) f10 = tanhClamp((d52 + 0.15) * 6.0);
    if (m12 !== undefined && Number.isFinite(m12)) f11 = tanhClamp(m12 * 3.0);
  }
  out[base] = f0;
  out[base + 1] = f1;
  out[base + 2] = f2;
  out[base + 3] = f3;
  out[base + 4] = f4;
  out[base + 5] = f5;
  out[base + 6] = f6;
  out[base + 7] = f7;
  out[base + 8] = f8;
  out[base + 9] = f9;
  out[base + 10] = f10;
  out[base + 11] = f11;
  void market;
}

/**
 * Label is +1 for a net-profitable long outcome, -1 for a net-profitable short
 * outcome, and 0 otherwise. Stops are evaluated first if both barriers occur in
 * one candle because OHLC data cannot reveal their intrabar ordering.
 * This is an approximation, not an execution simulator: gaps, spread changes,
 * market impact, funding, and slippage require a dedicated backtest.
 */
function buildCausalSnapshotMatrix(
  rows: IndicatorRow[],
  candles: OHLCV[],
  hasRealVolume: boolean,
  market: MarketType,
  endIdx: number,
  enable52wAndMomentum12_1: boolean = true,
  horizonBars: number = HORIZON
):
  { X: Float64Array[]; y: Int8Array; labelValid: Uint8Array; validFrom: number } {
  const hBars = Math.max(3, Math.min(20, Math.round(horizonBars)));
  const n = endIdx + 1;
  const validFrom = Math.min(35, Math.max(15, Math.floor(n * 0.15)));
  const xFlat = new Float64Array(n * FEATURE_COUNT);
  const X: Float64Array[] = new Array(n);
  const y = new Int8Array(n);
  const labelValid = new Uint8Array(n);
  const baseCostPct = Math.max(0, finiteOr(getRoundTripTransactionCostPct(market), 0));
  const costFraction = baseCostPct / 100;

  for (let i = 0; i < n; i++) {
    const base = i * FEATURE_COUNT;
    writeModelFeaturesAt(xFlat, base, i, rows, hasRealVolume, market, candles, enable52wAndMomentum12_1, baseCostPct);
    X[i] = xFlat.subarray(base, base + FEATURE_COUNT);
    if (i + hBars >= n) continue; // incomplete labels must not be used for training
    const row = rows[i];
    const price = finiteOr(row.close, 0);
    const fallbackAtr = Math.max(finiteOr(row.high, price) - finiteOr(row.low, price), Math.abs(price) * 0.01, 1e-6);
    const atr0 = finiteOr(row.atr, fallbackAtr);
    const atr = atr0 > 0 ? atr0 : fallbackAtr;
    const entry = candles[i + 1].open;
    if (!Number.isFinite(entry) || entry <= 0) continue;
    const targetMult = Math.max(1.5, Math.min(2.6, 1.45 + Math.sqrt(hBars) * 0.18));
    const stopMult = targetMult * 0.78;
    const bullTp = entry + targetMult * atr;
    const bullSl = entry - stopMult * atr;
    const bearTp = entry - targetMult * atr;
    const bearSl = entry + stopMult * atr;
    let bullHit = 0;
    let bearHit = 0;
    let maxFavLong = 0;
    let maxAdvLong = 0;
    let valid = true;
    for (let h = 1; h <= hBars; h++) {
      const bar = candles[i + h];
      if (!Number.isFinite(bar.high) || !Number.isFinite(bar.low) || !Number.isFinite(bar.close) || bar.high < bar.low) {
        valid = false;
        break;
      }
      maxFavLong = Math.max(maxFavLong, bar.high - entry);
      maxAdvLong = Math.max(maxAdvLong, entry - bar.low);
      if (bullHit === 0) {
        if (bar.low <= bullSl) bullHit = -1;
        else if (bar.high >= bullTp) bullHit = 1;
      }
      if (bearHit === 0) {
        if (bar.high >= bearSl) bearHit = -1;
        else if (bar.low <= bearTp) bearHit = 1;
      }
    }
    if (!valid) continue;
    labelValid[i] = 1;
    // A target hit must cover estimated round-trip transaction costs.
    if (bullHit === 1 && targetMult * atr / entry <= costFraction) bullHit = 0;
    if (bearHit === 1 && targetMult * atr / entry <= costFraction) bearHit = 0;
    const endPrice = candles[i + hBars].close;
    if (bullHit === 0 && (endPrice - entry) / entry - costFraction > 0.4 * atr / entry && maxFavLong > maxAdvLong) bullHit = 1;
    if (bearHit === 0 && (entry - endPrice) / entry - costFraction > 0.4 * atr / entry && maxAdvLong > maxFavLong) bearHit = 1;
    if (bullHit === 1 && bearHit !== 1) y[i] = 1;
    else if (bearHit === 1 && bullHit !== 1) y[i] = -1;
  }
  return { X, y, labelValid, validFrom };
}

interface Stump {
  feat: number;
  thresh: number;
  aboveWeight: number;
  belowWeight: number;
}
interface BinaryHead {
  w: Float64Array;
  b: number;
  prior: number;
  stumps: Stump[];
}
interface Models { dirModel: BinaryHead; edgeModel: BinaryHead }

/** Recency-weighted logistic regression plus a separately trained stump model. */
function fitBinaryHead(X: Float64Array[], indices: number[], targets: number[], absMode: boolean, halfLife: number): BinaryHead {
  const n = indices.length;
  const w = new Float64Array(FEATURE_COUNT);
  const stumps: Stump[] = [];
  if (n === 0) return { w, b: 0, prior: 0.5, stumps };
  const weights = new Float64Array(n);
  const latest = indices[n - 1];
  let totalWeight = 0;
  let positiveWeight = 0;
  for (let k = 0; k < n; k++) {
    const weight = Math.exp(-Math.LN2 * (latest - indices[k]) / halfLife);
    weights[k] = weight;
    totalWeight += weight;
    positiveWeight += weight * targets[k];
  }
  // A small symmetric prior avoids infinite logits on one-class slices.
  const prior = clamp((positiveWeight + 1) / (totalWeight + 2), 0.02, 0.98);
  const bInit = logit(prior);
  let b = bInit;
  if (n < 12) return { w, b, prior, stumps };
  const norm = n / totalWeight;
  for (let k = 0; k < n; k++) weights[k] *= norm;

  // Flatten selected feature rows into contiguous Float64Array with absMode pre-applied
  const featFlat = new Float64Array(n * FEATURE_COUNT);
  for (let k = 0; k < n; k++) {
    const x = X[indices[k]];
    const base = k * FEATURE_COUNT;
    if (absMode) {
      for (let f = 0; f < FEATURE_COUNT; f++) {
        const v = x[f];
        featFlat[base + f] = v < 0 ? -v : v;
      }
    } else {
      featFlat.set(x, base);
    }
  }

  const momentum = new Float64Array(FEATURE_COUNT);
  let biasMomentum = 0;
  const l2 = absMode ? 1.25 : 1.15;
  const grad = new Float64Array(FEATURE_COUNT);
  for (let epoch = 0; epoch < 24; epoch++) {
    grad.fill(0);
    let gradB = 0;
    for (let k = 0, base = 0; k < n; k++, base += FEATURE_COUNT) {
      const z =
        b +
        w[0] * featFlat[base] +
        w[1] * featFlat[base + 1] +
        w[2] * featFlat[base + 2] +
        w[3] * featFlat[base + 3] +
        w[4] * featFlat[base + 4] +
        w[5] * featFlat[base + 5] +
        w[6] * featFlat[base + 6] +
        w[7] * featFlat[base + 7] +
        w[8] * featFlat[base + 8] +
        w[9] * featFlat[base + 9] +
        w[10] * featFlat[base + 10] +
        w[11] * featFlat[base + 11];
      const clampedZ = z > 20 ? 20 : z < -20 ? -20 : z;
      const sig = 1 / (1 + Math.exp(-clampedZ));
      const error = (sig - targets[k]) * weights[k];
      gradB += error;
      grad[0] += error * featFlat[base];
      grad[1] += error * featFlat[base + 1];
      grad[2] += error * featFlat[base + 2];
      grad[3] += error * featFlat[base + 3];
      grad[4] += error * featFlat[base + 4];
      grad[5] += error * featFlat[base + 5];
      grad[6] += error * featFlat[base + 6];
      grad[7] += error * featFlat[base + 7];
      grad[8] += error * featFlat[base + 8];
      grad[9] += error * featFlat[base + 9];
      grad[10] += error * featFlat[base + 10];
      grad[11] += error * featFlat[base + 11];
    }
    const step = 0.16 / (1 + epoch * 0.08);
    biasMomentum = 0.55 * biasMomentum + 0.45 * (gradB / n + 0.35 * (b - bInit));
    b -= step * biasMomentum;
    for (let f = 0; f < FEATURE_COUNT; f++) {
      momentum[f] = 0.55 * momentum[f] + 0.45 * (grad[f] / n + l2 * w[f]);
      w[f] -= step * momentum[f];
    }
  }

  // Standalone boosted stump model using single-pass 6-bin histogram over THRESHOLDS = [-0.55, -0.25, 0, 0.25, 0.55]
  if (n >= 24) {
    const scores = new Float64Array(n);
    scores.fill(bInit);
    const lambda = 28;
    const minChild = Math.max(10, Math.floor(n * 0.14));
    const binOfFlat = new Uint8Array(n * FEATURE_COUNT);
    for (let k = 0, base = 0; k < n; k++, base += FEATURE_COUNT) {
      for (let f = 0; f < FEATURE_COUNT; f++) {
        const v = featFlat[base + f];
        binOfFlat[base + f] =
          v < -0.55 ? 0 : v < -0.25 ? 1 : v < 0 ? 2 : v < 0.25 ? 3 : v < 0.55 ? 4 : 5;
      }
    }
    const gradients = new Float64Array(n);
    const hessians = new Float64Array(n);
    const gBins = new Float64Array(FEATURE_COUNT * 6);
    const hBins = new Float64Array(FEATURE_COUNT * 6);
    const cBins = new Int32Array(FEATURE_COUNT * 6);

    for (let round = 0; round < 2; round++) {
      let totalG = 0;
      let totalH = 0;
      for (let k = 0; k < n; k++) {
        const sz = scores[k];
        const clampedSz = sz > 20 ? 20 : sz < -20 ? -20 : sz;
        const p = 1 / (1 + Math.exp(-clampedSz));
        const g = (targets[k] - p) * weights[k];
        const h = Math.max(0.01, p * (1 - p)) * weights[k];
        gradients[k] = g;
        hessians[k] = h;
        totalG += g;
        totalH += h;
      }
      gBins.fill(0);
      hBins.fill(0);
      cBins.fill(0);
      for (let k = 0, base = 0; k < n; k++, base += FEATURE_COUNT) {
        const g = gradients[k];
        const h = hessians[k];
        let slot = binOfFlat[base];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
        slot = 6 + binOfFlat[base + 1];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
        slot = 12 + binOfFlat[base + 2];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
        slot = 18 + binOfFlat[base + 3];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
        slot = 24 + binOfFlat[base + 4];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
        slot = 30 + binOfFlat[base + 5];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
        slot = 36 + binOfFlat[base + 6];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
        slot = 42 + binOfFlat[base + 7];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
        slot = 48 + binOfFlat[base + 8];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
        slot = 54 + binOfFlat[base + 9];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
        slot = 60 + binOfFlat[base + 10];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
        slot = 66 + binOfFlat[base + 11];
        gBins[slot] += g; hBins[slot] += h; cBins[slot]++;
      }

      const rootGain = (totalG * totalG) / (totalH + lambda);
      let bestGain = 0.62;
      let best: Stump | null = null;
      for (let f = 0; f < FEATURE_COUNT; f++) {
        const fBase = f * 6;
        let aboveG = 0;
        let aboveH = 0;
        let aboveCount = 0;
        for (let tIdx = THRESHOLDS.length - 1; tIdx >= 0; tIdx--) {
          const binSlot = fBase + tIdx + 1;
          aboveG += gBins[binSlot];
          aboveH += hBins[binSlot];
          aboveCount += cBins[binSlot];
          if (aboveCount < minChild || n - aboveCount < minChild) continue;
          const belowG = totalG - aboveG;
          const belowH = totalH - aboveH;
          const gain =
            (aboveG * aboveG) / (aboveH + lambda) +
            (belowG * belowG) / (belowH + lambda) -
            rootGain;
          if (gain > bestGain) {
            bestGain = gain;
            best = {
              feat: f,
              thresh: THRESHOLDS[tIdx],
              aboveWeight: clamp(aboveG / (aboveH + lambda), -0.55, 0.55) * 0.2,
              belowWeight: clamp(belowG / (belowH + lambda), -0.55, 0.55) * 0.2,
            };
          }
        }
      }
      if (!best) break;
      stumps.push(best);
      const bestFeat = best.feat;
      const bestThresh = best.thresh;
      const aboveW = best.aboveWeight;
      const belowW = best.belowWeight;
      for (let k = 0, idx = bestFeat; k < n; k++, idx += FEATURE_COUNT) {
        scores[k] += featFlat[idx] >= bestThresh ? aboveW : belowW;
      }
    }
  }
  return { w, b, prior, stumps };
}

function fitModels(X: Float64Array[], y: Int8Array, labelValid: Uint8Array, start: number, end: number): Models {
  const all: number[] = [];
  const edgeTargets: number[] = [];
  const directional: number[] = [];
  const dirTargets: number[] = [];
  for (let i = start; i <= end; i++) {
    if (!labelValid[i]) continue;
    all.push(i);
    edgeTargets.push(y[i] === 0 ? 0 : 1);
    if (y[i] !== 0) {
      directional.push(i);
      dirTargets.push(y[i] === 1 ? 1 : 0);
    }
  }
  return {
    edgeModel: fitBinaryHead(X, all, edgeTargets, true, 160),
    // Do not balance classes without correcting the resulting probabilities.
    dirModel: fitBinaryHead(X, directional, dirTargets, false, 120),
  };
}

const _safeXScratch = new Float64Array(FEATURE_COUNT);

function predictHead(head: BinaryHead, x: Float64Array, absMode: boolean): number {
  const w = head.w;
  let z = head.b;
  if (absMode) {
    z +=
      w[0] * (x[0] < 0 ? -x[0] : x[0]) +
      w[1] * (x[1] < 0 ? -x[1] : x[1]) +
      w[2] * (x[2] < 0 ? -x[2] : x[2]) +
      w[3] * (x[3] < 0 ? -x[3] : x[3]) +
      w[4] * (x[4] < 0 ? -x[4] : x[4]) +
      w[5] * (x[5] < 0 ? -x[5] : x[5]) +
      w[6] * (x[6] < 0 ? -x[6] : x[6]) +
      w[7] * (x[7] < 0 ? -x[7] : x[7]) +
      w[8] * (x[8] < 0 ? -x[8] : x[8]) +
      w[9] * (x[9] < 0 ? -x[9] : x[9]) +
      w[10] * (x[10] < 0 ? -x[10] : x[10]) +
      w[11] * (x[11] < 0 ? -x[11] : x[11]);
  } else {
    z +=
      w[0] * x[0] +
      w[1] * x[1] +
      w[2] * x[2] +
      w[3] * x[3] +
      w[4] * x[4] +
      w[5] * x[5] +
      w[6] * x[6] +
      w[7] * x[7] +
      w[8] * x[8] +
      w[9] * x[9] +
      w[10] * x[10] +
      w[11] * x[11];
  }
  const logistic = sigmoid(z);
  if (head.stumps.length === 0) return logistic;
  let stumpLogit = logit(head.prior);
  for (let sIdx = 0; sIdx < head.stumps.length; sIdx++) {
    const stump = head.stumps[sIdx];
    const raw = x[stump.feat];
    const value = absMode ? (raw < 0 ? -raw : raw) : raw;
    stumpLogit += value >= stump.thresh ? stump.aboveWeight : stump.belowWeight;
  }
  return 0.70 * logistic + 0.30 * sigmoid(stumpLogit);
}

function predictModels(models: Models, x: Float64Array):
  { pEdge: number; pBullCond: number; pBuy: number; pSell: number; pNoTrade: number } {
  for (let f = 0; f < FEATURE_COUNT; f++) {
    const v = x[f];
    _safeXScratch[f] = v === v && Number.isFinite(v) ? (v > 1 ? 1 : v < -1 ? -1 : v) : 0;
  }
  const pEdge = clamp(predictHead(models.edgeModel, _safeXScratch, true), 0.02, 0.98);
  const pBullCond = clamp(predictHead(models.dirModel, _safeXScratch, false), 0.02, 0.98);
  return { pEdge, pBullCond, pBuy: pEdge * pBullCond, pSell: pEdge * (1 - pBullCond), pNoTrade: 1 - pEdge };
}

function topFeaturesFor(features: Float64Array, importance: Float64Array): FeatureImportanceItem[] {
  let max = 0;
  for (let f = 0; f < FEATURE_COUNT; f++) max = Math.max(max, finiteOr(importance[f], 0));
  return Array.from({ length: FEATURE_COUNT }, (_, f) => {
    const value = finiteOr(features[f], 0);
    const direction: FeatureImportanceItem['direction'] = value > 0.15 ? 'bullish' : value < -0.15 ? 'bearish' : 'neutral';
    return { name: FEATURE_NAMES[f], importance: max > 0 ? Math.round(clamp(importance[f] / max * 100, 0, 100)) : 0, direction };
  }).sort((a, b) => b.importance - a.importance).slice(0, 5);
}

/**
 * Ensures NO TRADE strictly exceeds both BUY and SELL probabilities when a trade
 * is blocked by a critical false-signal gate or irreconcilable tie, keeping sum = 100.
 */
export function enforceNoTradeDominance(probabilities: SignalProbabilities): void {
  const b = Math.max(0, finiteOr(probabilities.buyProbability, 0));
  const s = Math.max(0, finiteOr(probabilities.sellProbability, 0));
  const n = Math.max(0, finiteOr(probabilities.noTradeProbability, 0));

  if (n > b && n > s && b + s + n === 100) {
    probabilities.predictedDirection = 'NO TRADE';
    probabilities.expectedMovePct = 0;
    probabilities.potentialMaxMovePct = null;
    return;
  }

  let targetNoTrade = Math.max(52, Math.min(98, n));
  if ((100 - targetNoTrade) % 2 !== 0 && Math.abs(b - s) <= 1e-6) {
    targetNoTrade = Math.min(98, targetNoTrade + 1);
  }
  const rem = 100 - targetNoTrade;
  const dirSum = b + s;
  let newBuy = 0;
  let newSell = 0;
  if (dirSum > 0) {
    newBuy = Math.round((rem * b) / dirSum);
    newSell = rem - newBuy;
  }
  probabilities.buyProbability = newBuy;
  probabilities.sellProbability = newSell;
  probabilities.noTradeProbability = targetNoTrade;
  probabilities.predictedDirection = 'NO TRADE';
  probabilities.expectedMovePct = 0;
  probabilities.potentialMaxMovePct = null;
}

/**
 * Aligns BUY / SELL / NO TRADE probabilities cleanly with the bullish vs bearish
 * signal count comparison so the winning side strictly exceeds both the opposite
 * side and no-trade (or no-trade leads when counts are tied).
 */
export function alignProbabilitiesToSignalTally(
  probabilities: SignalProbabilities,
  bullishCount: number,
  bearishCount: number,
  neutralCount: number
): void {
  const b0 = Math.max(0, finiteOr(probabilities.buyProbability, 0));
  const s0 = Math.max(0, finiteOr(probabilities.sellProbability, 0));
  const n0 = Math.max(0, finiteOr(probabilities.noTradeProbability, 0));
  const total = Math.max(1, bullishCount + bearishCount + neutralCount);
  const tB = (bullishCount / total) * 100;
  const tS = (bearishCount / total) * 100;
  const tN = (neutralCount / total) * 100;

  // Blend ML/ortho probabilities with signal comparison tally
  let bWeight = 0.55 * b0 + 0.45 * tB;
  let sWeight = 0.55 * s0 + 0.45 * tS;
  let nWeight = 0.55 * n0 + 0.45 * tN;

  if (bullishCount > bearishCount) {
    const floor = Math.max(sWeight, nWeight) + Math.max(6, (bullishCount - bearishCount) * 3);
    if (bWeight < floor) bWeight = floor;
    let [bR, sR, nR] = roundDistribution(bWeight, sWeight, nWeight);
    while (bR <= Math.max(sR, nR)) {
      if (nR >= sR && nR > 0) nR--;
      else if (sR > 0) sR--;
      else break;
      bR++;
    }
    probabilities.buyProbability = bR;
    probabilities.sellProbability = sR;
    probabilities.noTradeProbability = nR;
    probabilities.predictedDirection = 'BUY';
  } else if (bearishCount > bullishCount) {
    const floor = Math.max(bWeight, nWeight) + Math.max(6, (bearishCount - bullishCount) * 3);
    if (sWeight < floor) sWeight = floor;
    let [bR, sR, nR] = roundDistribution(bWeight, sWeight, nWeight);
    while (sR <= Math.max(bR, nR)) {
      if (nR >= bR && nR > 0) nR--;
      else if (bR > 0) bR--;
      else break;
      sR++;
    }
    probabilities.buyProbability = bR;
    probabilities.sellProbability = sR;
    probabilities.noTradeProbability = nR;
    probabilities.predictedDirection = 'SELL';
  } else {
    const [bR, sR, nR] = roundDistribution(bWeight, sWeight, nWeight);
    probabilities.buyProbability = bR;
    probabilities.sellProbability = sR;
    probabilities.noTradeProbability = nR;
    enforceNoTradeDominance(probabilities);
  }
}

/**
 * Chronological walk-forward evaluation with a forward-label purge and buffer.
 * OOS accuracy is direction accuracy conditional on an actual +/- label, not
 * the hit rate or profitability of all actionable trading signals. Brier score
 * is averaged over three classes for the unblended, uncalibrated ML prediction.
 *
 * The final ML prediction and historical evaluation use the same causal feature
 * builder. The heuristic blend is NOT itself evaluated by these OOS metrics.
 */
export function runWalkForwardMLPredictor(
  endIdx: number,
  rows: IndicatorRow[],
  candles: OHLCV[],
  currentOrtho: OrthogonalFeatureVector,
  hasRealVolume: boolean,
  market: MarketType,
  expectedMoveAbsPct: number,
  enable52wAndMomentum12_1: boolean = true,
  horizonBars: number = HORIZON
): {
  mlMetrics: MLPredictionMetrics;
  probabilities: SignalProbabilities;
  calibration: ConfidenceCalibrationReport;
} {
  if (!Number.isInteger(endIdx) || endIdx < 0 || endIdx >= rows.length || endIdx >= candles.length) {
    throw new RangeError('endIdx must reference an existing indicator row and candle');
  }
  if (!Number.isFinite(expectedMoveAbsPct) || expectedMoveAbsPct < 0) {
    throw new RangeError('expectedMoveAbsPct must be finite and non-negative');
  }
  const hBars = Math.max(3, Math.min(20, Math.round(horizonBars)));
  const purgeGap = hBars + EMBARGO;

  const { X, y, labelValid, validFrom } = buildCausalSnapshotMatrix(
    rows,
    candles,
    hasRealVolume,
    market,
    endIdx,
    enable52wAndMomentum12_1,
    hBars
  );
  const currentModelFeatures = X[endIdx];
  const trainMaxIdx = endIdx - purgeGap;
  const trainSpan = Math.max(0, trainMaxIdx - validFrom + 1);
  let availableTrainCount = 0;
  for (let k = validFrom; k <= trainMaxIdx; k++) availableTrainCount += labelValid[k];
  const featBuy = Math.max(0, finiteOr(currentOrtho.buyScore, 0));
  const featSell = Math.max(0, finiteOr(currentOrtho.sellScore, 0));
  const featNoTrade = Math.max(0, finiteOr(currentOrtho.noTradeScore, 0));

  const makeProbabilities = (buy: number, sell: number, noTrade: number): SignalProbabilities => {
    let [buyProbability, sellProbability, noTradeProbability] = roundDistribution(buy, sell, noTrade);
    let predictedDirection: SignalProbabilities['predictedDirection'];
    if (noTradeProbability >= Math.max(buyProbability, sellProbability)) {
      predictedDirection = 'NO TRADE';
    } else if (buyProbability > sellProbability) {
      predictedDirection = 'BUY';
    } else if (sellProbability > buyProbability) {
      predictedDirection = 'SELL';
    } else if (buy > sell + 1e-6 && sellProbability > 0) {
      buyProbability += 1;
      sellProbability -= 1;
      predictedDirection = 'BUY';
    } else if (sell > buy + 1e-6 && buyProbability > 0) {
      sellProbability += 1;
      buyProbability -= 1;
      predictedDirection = 'SELL';
    } else {
      predictedDirection = 'NO TRADE';
      let targetNoTrade = Math.max(34, noTradeProbability);
      if ((100 - targetNoTrade) % 2 !== 0) targetNoTrade = Math.min(98, targetNoTrade + 1);
      const rem = 100 - targetNoTrade;
      buyProbability = Math.floor(rem / 2);
      sellProbability = rem - buyProbability;
      noTradeProbability = targetNoTrade;
    }
    const directionProbability = predictedDirection === 'BUY' ? buyProbability : predictedDirection === 'SELL' ? sellProbability : 0;
    const totalDirProb = Math.max(1, buyProbability + sellProbability);
    const dirShare = directionProbability / totalDirProb; // conditional P(dir | trade), in [0.5, 1.0]
    const convictionScale = clamp((100 - noTradeProbability) / 100 * 0.4 + dirShare * 0.72, 0.45, 1.05);
    const cost = Math.max(0, finiteOr(getRoundTripTransactionCostPct(market), 0));
    const expectedMovePct = predictedDirection === 'NO TRADE' ? 0
      : Number(Math.max(0, convictionScale * expectedMoveAbsPct - cost).toFixed(2));
    return { buyProbability, sellProbability, noTradeProbability, predictedDirection, expectedMovePct,
      signalStrength: Math.round(Math.max(featBuy, featSell)),
      buyScore: currentOrtho.buyScore, sellScore: currentOrtho.sellScore, noTradeScore: currentOrtho.noTradeScore,
      supportingEvidence: currentOrtho.supportingEvidence, conflictingEvidence: currentOrtho.conflictingEvidence };
  };

  const fallback = (): {
    mlMetrics: MLPredictionMetrics;
    probabilities: SignalProbabilities;
    calibration: ConfidenceCalibrationReport;
  } => {
    const probabilities = makeProbabilities(featBuy, featSell, featNoTrade);
    const magnitudes = new Float64Array(FEATURE_COUNT);
    for (let f = 0; f < FEATURE_COUNT; f++) magnitudes[f] = Math.abs(finiteOr(currentOrtho.features[f], 0));
    const rawConf = Math.max(probabilities.buyProbability, probabilities.sellProbability);
    const calibration = buildConfidenceCalibrationReport(rawConf, [], endIdx);
    return {
      mlMetrics: { enabled: false, modelType: 'Heuristic baseline (insufficient walk-forward history)',
        sampleCount: availableTrainCount, oosSamples: 0, oosAccuracy: 0, inSampleAccuracy: 0,
        overfittingGap: 0, overfitRisk: 'LOW', brierScore: 0.25,
        mlBuyProb: probabilities.buyProbability, mlSellProb: probabilities.sellProbability,
        mlNoTradeProb: probabilities.noTradeProbability, topFeatures: topFeaturesFor(currentOrtho.features, magnitudes) },
      probabilities,
      calibration,
    };
  };

  if (availableTrainCount < 45) return fallback();
  const foldCount = 3;
  const oosWindowStart = validFrom + Math.floor(trainSpan * 0.45);
  const oosSpan = trainMaxIdx - oosWindowStart + 1;
  const foldLen = Math.max(8, Math.floor(oosSpan / foldCount));
  let oosTotal = 0, oosDirTotal = 0, oosDirCorrect = 0, oosBrierSum = 0;
  let isDirTotal = 0, isDirCorrect = 0;
  let oosHighTotal = 0, oosHighCorrect = 0, isHighTotal = 0, isHighCorrect = 0;
  const oosObservations: CalibrationObservation[] = [];

  for (let fold = 0; fold < foldCount; fold++) {
    const testStart = oosWindowStart + fold * foldLen;
    const testEnd = fold === foldCount - 1 ? trainMaxIdx : Math.min(trainMaxIdx, testStart + foldLen - 1);
    const purgedTrainEnd = testStart - purgeGap;
    if (purgedTrainEnd - validFrom < 24 || testEnd < testStart) continue;
    const models = fitModels(X, y, labelValid, validFrom, purgedTrainEnd);
    if (fold === foldCount - 1) {
      for (let k = validFrom; k <= purgedTrainEnd; k++) {
        if (!labelValid[k] || y[k] === 0) continue;
        const pred = predictModels(models, X[k]);
        const correct = (pred.pBullCond >= 0.5) === (y[k] === 1);
        isDirTotal++;
        if (correct) isDirCorrect++;
        if (Math.abs(pred.pBullCond - 0.5) >= 0.08 && pred.pEdge >= 0.48) {
          isHighTotal++;
          if (correct) isHighCorrect++;
        }
      }
    }
    for (let k = testStart; k <= testEnd; k++) {
      if (!labelValid[k]) continue;
      const pred = predictModels(models, X[k]);
      const actual = y[k];
      oosBrierSum += ((pred.pBuy - (actual === 1 ? 1 : 0)) ** 2 +
        (pred.pSell - (actual === -1 ? 1 : 0)) ** 2 +
        (pred.pNoTrade - (actual === 0 ? 1 : 0)) ** 2) / 3;
      oosTotal++;
      if (actual !== 0) {
        const correct = (pred.pBullCond >= 0.5) === (actual === 1);
        oosDirTotal++;
        if (correct) oosDirCorrect++;
        oosObservations.push({
          predictedProbPct: clamp(Math.max(pred.pBullCond, 1 - pred.pBullCond) * 100, 50, 98),
          actualWin: correct,
        });
        if (Math.abs(pred.pBullCond - 0.5) >= 0.08 && pred.pEdge >= 0.48) {
          oosHighTotal++;
          if (correct) oosHighCorrect++;
        }
      }
    }
  }
  // Do not present an unevaluated model as validated.
  if (oosTotal === 0 || oosDirTotal === 0 || isDirTotal === 0) return fallback();

  const fullModels = fitModels(X, y, labelValid, validFrom, trainMaxIdx);
  const useHighConv = oosHighTotal >= 12 && isHighTotal >= 12;
  const oosAccuracy = Number((100 * (useHighConv ? oosHighCorrect / oosHighTotal : oosDirCorrect / oosDirTotal)).toFixed(1));
  const inSampleAccuracy = Number((100 * (useHighConv ? isHighCorrect / isHighTotal : isDirCorrect / isDirTotal)).toFixed(1));
  const overfittingGap = Number((inSampleAccuracy - oosAccuracy).toFixed(1));
  const overfitRisk: MLPredictionMetrics['overfitRisk'] = overfittingGap > 14 ? 'HIGH' : overfittingGap > 7 ? 'MODERATE' : 'LOW';
  const brierScore = Number((oosBrierSum / oosTotal).toFixed(3));

  const rawPred = predictModels(fullModels, currentModelFeatures);
  const rawCondPct = clamp(Math.max(rawPred.pBullCond, 1 - rawPred.pBullCond) * 100, 50, 98);
  const calibration = buildConfidenceCalibrationReport(rawCondPct, oosObservations, endIdx);

  // Calibrate directional probability via Beta shrinkage toward empirical OOS bucket hit rate when >=12 OOS obs exist
  let pBuyCal = rawPred.pBuy;
  let pSellCal = rawPred.pSell;
  if (calibration.enabled && oosObservations.length >= 12) {
    const calCondShare = clamp(calibration.calibratedConfidence / 100, 0.35, 0.94);
    const activeEdge = rawPred.pBuy + rawPred.pSell;
    if (rawPred.pBullCond >= 0.5) {
      pBuyCal = activeEdge * calCondShare;
      pSellCal = activeEdge * (1 - calCondShare);
    } else {
      pSellCal = activeEdge * calCondShare;
      pBuyCal = activeEdge * (1 - calCondShare);
    }
  }

  const [mlBuyProb, mlSellProb, mlNoTradeProb] = roundDistribution(pBuyCal, pSellCal, rawPred.pNoTrade);
  const oosCap = oosAccuracy >= 55 ? 0.66 : oosAccuracy >= 52 ? 0.48 : 0.25;
  const moderateCap = oosAccuracy >= 72 ? 0.62 : 0.44;
  const riskAuthorityCap = Math.min(
    oosCap,
    overfitRisk === 'HIGH' ? 0.25 : overfitRisk === 'MODERATE' ? moderateCap : 0.66
  );
  const sampleAuthority = clamp(oosTotal / 70, 0.16, 0.66);
  const authority = Math.min(riskAuthorityCap, sampleAuthority);
  const featTotal = featBuy + featSell + featNoTrade;
  const heuristicBuy = featTotal > 0 ? featBuy / featTotal : 0;
  const heuristicSell = featTotal > 0 ? featSell / featTotal : 0;
  const heuristicNoTrade = featTotal > 0 ? featNoTrade / featTotal : 1;
  // Blend unrounded calibrated values; round only once when building the output.
  const probabilities = makeProbabilities(
    authority * pBuyCal + (1 - authority) * heuristicBuy,
    authority * pSellCal + (1 - authority) * heuristicSell,
    authority * rawPred.pNoTrade + (1 - authority) * heuristicNoTrade
  );

  // Relative model-weight/split indicator, not causal feature importance.
  const importance = new Float64Array(FEATURE_COUNT);
  for (let f = 0; f < FEATURE_COUNT; f++) {
    let count = 0;
    for (const s of fullModels.dirModel.stumps) if (s.feat === f) count++;
    for (const s of fullModels.edgeModel.stumps) if (s.feat === f) count++;
    importance[f] = Math.abs(fullModels.dirModel.w[f]) + 0.35 * Math.abs(fullModels.edgeModel.w[f]) + count * 0.2;
  }
  return {
    mlMetrics: { enabled: true, modelType: 'Walk-Forward Purged Edge x Direction (L2 Logistic + Newton Stumps)',
      sampleCount: availableTrainCount, oosSamples: oosTotal, oosAccuracy, inSampleAccuracy, overfittingGap,
      overfitRisk, brierScore, mlBuyProb, mlSellProb, mlNoTradeProb,
      topFeatures: topFeaturesFor(currentModelFeatures, importance) },
    probabilities,
    calibration,
  };
}


