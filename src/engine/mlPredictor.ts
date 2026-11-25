import {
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

export const FEATURE_NAMES = [
  'Trend Stack & Supertrend',
  'ADX Directional Spread',
  'Momentum & Acceleration',
  'Volume & OBV Flow',
  'Market Structure (BOS/ChoCH)',
  'Multi-Timeframe Alignment',
  'S/R & Fib/VP Location',
  'Volatility & Squeeze Release',
  'Entry Timing (Anti-Chase)',
  'Cost-Adjusted Edge',
] as const;

export const FEATURE_COUNT = 10;

export interface OrthogonalFeatureVector {
  features: Float64Array; // length 10, each roughly [-1, +1]
  buyScore: number; // 0-100
  sellScore: number; // 0-100
  noTradeScore: number; // 0-100
  supportingEvidence: string[];
  conflictingEvidence: string[];
}

function tanhClamp(x: number): number {
  const ex = Math.exp(Math.max(-12, Math.min(12, 2 * x)));
  return (ex - 1) / (ex + 1);
}

/**
 * Extracts 10 orthogonal, de-duplicated normalized features strictly causally at bar `i`.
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
  vp?: VolumeProfileResult | null
): OrthogonalFeatureVector {
  const row = rows[i];
  const prevRow = i > 0 ? rows[i - 1] : row;
  const price = row.close;
  const atr = row.atr ?? Math.max(row.high - row.low, price * 0.01);
  const safeAtr = atr > 0 ? atr : Math.max(price * 0.01, 1e-6);

  // 1. Trend Slope (EMA fast + Donchian Channels + Supertrend)
  const e9 = row.ema9 ?? row.emaFast ?? price;
  const e21 = row.emaFast ?? price;
  const e50 = row.emaMid ?? e21;
  const e200 = row.emaSlow ?? e50;
  const e21Prev = prevRow.emaFast ?? e21;
  const emaSpread = ((e9 - e21) * 0.4 + (e21 - e50) * 0.35 + (e50 - e200) * 0.25) / safeAtr;
  const emaSlope = ((e21 - e21Prev) / safeAtr) * 3.0;
  const supertrendTerm = row.supertrendBull !== undefined ? (row.supertrendBull ? 0.4 : -0.4) : 0;
  const donTerm =
    row.donM !== undefined
      ? price > row.donM && e21 >= row.donM * 0.995
        ? 0.35
        : price < row.donM && e21 <= row.donM * 1.005
        ? -0.35
        : 0
      : 0;
  const sma200Term = row.sma200 !== undefined ? (price > row.sma200 ? 0.15 : -0.15) : 0;
  const trendSlope = tanhClamp(emaSpread * 0.42 + emaSlope * 0.32 + supertrendTerm + donTerm + sma200Term);

  // 2. ADX Directional Spread
  const adx = row.adx ?? 20;
  const diPlus = row.diPlus ?? 20;
  const diMinus = row.diMinus ?? 20;
  const diSum = diPlus + diMinus;
  const diDiffNorm = diSum > 0 ? (diPlus - diMinus) / diSum : 0;
  const adxStrength = Math.min(1, Math.max(0, (adx - 10) / 30));
  const adxDirectional = tanhClamp(diDiffNorm * (0.4 + 0.9 * adxStrength) * 1.6);

  // 3. Momentum Composite (MACD Hist/ATR + centered RSI + StochRSI + ROC acceleration)
  const macdHistNorm =
    row.macdHist !== undefined ? Math.max(-1.5, Math.min(1.5, (row.macdHist / safeAtr) * 3.0)) : 0;
  const rsi = row.rsi ?? 50;
  const rsiTerm = Math.max(-1, Math.min(1, (rsi - 50) / 25));
  const stochK = row.stochRsiK ?? 50;
  const stochD = row.stochRsiD ?? 50;
  const stochCross = Math.max(-0.5, Math.min(0.5, (stochK - stochD) / 35));
  const momAccelTerm =
    row.momAccel !== undefined ? Math.max(-0.6, Math.min(0.6, row.momAccel / 4.0)) : 0;
  const momentumComposite = tanhClamp(
    macdHistNorm * 0.45 + rsiTerm * 0.35 + stochCross * 0.25 + momAccelTerm * 0.35
  );

  // 4. Volume & OBV Flow (strictly zeroed on non-volume feeds like spot Forex)
  let volumeFlow = 0;
  if (hasRealVolume) {
    const relVol = row.relVol ?? 1;
    const candleDir = row.close > row.open ? 1 : row.close < row.open ? -1 : 0;
    const obvSlope =
      row.obv !== undefined && row.obvEma !== undefined
        ? row.obv > row.obvEma
          ? 0.55
          : -0.55
        : 0;
    const obvDir =
      row.obv !== undefined && prevRow.obv !== undefined
        ? row.obv > prevRow.obv
          ? 0.25
          : row.obv < prevRow.obv
          ? -0.25
          : 0
        : 0;
    const volConfirm = relVol > 1.15 ? candleDir * Math.min(0.65, (relVol - 1) * 0.45) : 0;
    volumeFlow = tanhClamp(obvSlope + obvDir + volConfirm);
  }

  // 5. Market Structure (BOS / ChoCH / HH-HL / Liquidity Sweeps / False Breakouts)
  let structRaw = 0;
  if (structure.swingTrend === 'BULLISH_HH_HL') structRaw += 0.4;
  else if (structure.swingTrend === 'BEARISH_LH_LL') structRaw -= 0.4;
  if (structure.bos === 'BULLISH') structRaw += 0.45;
  else if (structure.bos === 'BEARISH') structRaw -= 0.45;
  if (structure.choch === 'BULLISH') structRaw += 0.55;
  else if (structure.choch === 'BEARISH') structRaw -= 0.55;
  if (structure.liquiditySweep === 'BULLISH_SWEEP') structRaw += 0.45;
  else if (structure.liquiditySweep === 'BEARISH_SWEEP') structRaw -= 0.45;
  if (structure.falseBreakout === 'FAILED_BULL_BREAKOUT') structRaw -= 0.65;
  else if (structure.falseBreakout === 'FAILED_BEAR_BREAKDOWN') structRaw += 0.65;
  const marketStructure = tanhClamp(structRaw);

  // 6. MTF Agreement
  const mtfAgreement = Math.max(-1, Math.min(1, mtf.agreementScore));

  // 7. S/R (EMA200 + RSI), Demand/Supply, Fib & VP (POC/VAH/VAL) Location
  let locRaw = 0;
  if (structure.inDemandZone) locRaw += 0.5;
  if (structure.inSupplyZone) locRaw -= 0.5;
  if (inFib && inVa) {
    locRaw += row.close >= row.open ? 0.35 : -0.25;
  } else if (inFib) {
    locRaw += trendSlope >= 0 ? 0.2 : -0.2;
  }
  if (vp && !vp.isTickEstimated) {
    const nearVal = Math.abs(price - vp.VAL) <= 0.8 * safeAtr;
    const nearVah = Math.abs(price - vp.VAH) <= 0.8 * safeAtr;
    const nearPoc = Math.abs(price - vp.POC) <= 0.65 * safeAtr;
    if (nearVal && row.close >= row.open) locRaw += 0.35;
    if (nearVah && row.close <= row.open) locRaw -= 0.35;
    if (nearPoc) locRaw += row.close >= vp.POC ? 0.2 : -0.2;
  }
  if (fib) {
    const fib50 = fib.levels['50.0'];
    if (Math.abs(price - fib50) <= 0.6 * safeAtr) locRaw += row.close >= row.open ? 0.2 : -0.2;
  }
  const dist200Sr = (price - e200) / safeAtr;
  if (dist200Sr >= -0.4 && dist200Sr <= 2.6 && rsi >= 44 && rsi <= 68) locRaw += 0.3;
  else if (dist200Sr <= 0.4 && dist200Sr >= -2.6 && rsi >= 30 && rsi <= 54) locRaw -= 0.3;
  if (structure.distToResistanceAtr !== null && structure.distToResistanceAtr < 0.8 && !row.brkUp) {
    locRaw -= 0.35; // capped right under resistance
  }
  if (structure.distToSupportAtr !== null && structure.distToSupportAtr < 0.8 && !row.brkDn) {
    locRaw += 0.35; // anchored right on support
  }
  const srLocation = tanhClamp(locRaw);

  // 8. Volatility, Squeeze Release & Trend Reversal Convergence (MACD + Volume + Breakout + Candlestick)
  let volCtxRaw = 0;
  if (row.brkUp && (regime.ttmSqueeze || (row.relVol ?? 1) >= 1.15)) volCtxRaw += 0.65;
  if (row.brkDn && (regime.ttmSqueeze || (row.relVol ?? 1) >= 1.15)) volCtxRaw -= 0.65;
  if (regime.ttmSqueeze && !row.brkUp && !row.brkDn) {
    volCtxRaw += trendSlope * 0.25;
  }
  const p = row.patterns;
  const hasBullCandle =
    p.bullishEngulfing || p.hammer || p.morningStar || p.piercingLine || p.threeWhiteSoldiers || p.bullishMarubozu;
  const hasBearCandle =
    p.bearishEngulfing || p.shootingStar || p.eveningStar || p.darkCloudCover || p.threeBlackCrows || p.bearishMarubozu;
  const revVolUp = !hasRealVolume || (row.relVol ?? 1) >= 1.15 || (row.obv !== undefined && row.obvEma !== undefined && row.obv > row.obvEma);
  const revVolDn = !hasRealVolume || (row.relVol ?? 1) >= 1.15 || (row.obv !== undefined && row.obvEma !== undefined && row.obv < row.obvEma);
  if ((row.macdHist ?? 0) > (prevRow.macdHist ?? 0) && revVolUp && (row.brkUp || structure.choch === 'BULLISH' || hasBullCandle)) {
    volCtxRaw += 0.4;
  }
  if ((row.macdHist ?? 0) < (prevRow.macdHist ?? 0) && revVolDn && (row.brkDn || structure.choch === 'BEARISH' || hasBearCandle)) {
    volCtxRaw -= 0.4;
  }
  if (regime.detailedRegime === 'UNUSUAL / DISLOCATED') {
    volCtxRaw *= 0.3;
  }
  const volatilityContext = tanhClamp(volCtxRaw);

  // 9. Entry Timing (EMA21 control + Macro EMA200 headroom + falling-knife / blowoff avoidance)
  const distEma21Atr = (price - e21) / safeAtr;
  const distEma200Atr = (price - e200) / safeAtr;
  let timingRaw = 0;
  if (trendSlope > 0.1) {
    if (distEma21Atr >= 0 && distEma21Atr <= 3.0) {
      timingRaw = distEma200Atr >= -0.5 && distEma200Atr <= 3.0 ? 0.65 : distEma200Atr > 3.8 ? -0.35 : 0.35;
    } else if (distEma21Atr > 3.6 && rsi >= 76) {
      timingRaw = -0.75;
    } else if (distEma21Atr < -0.3 && rsi < 42) {
      timingRaw = -0.55; // falling-knife pullback risk
    }
  } else if (trendSlope < -0.1) {
    if (distEma21Atr <= 0 && distEma21Atr >= -3.0) {
      timingRaw = distEma200Atr <= 0.5 && distEma200Atr >= -2.7 ? -0.65 : distEma200Atr < -3.6 ? 0.35 : -0.35;
    } else if (distEma21Atr < -3.6 && rsi <= 24) {
      timingRaw = 0.75;
    } else if (distEma21Atr > 0.3 && rsi > 58) {
      timingRaw = 0.45;
    }
  }
  const entryTiming = tanhClamp(timingRaw);

  // 10. Cost-Adjusted Expected Directional Edge
  const costPct = getRoundTripTransactionCostPct(market);
  const atrPct = (safeAtr / Math.max(price, 1e-8)) * 100;
  const edgeRatio = costPct > 0 ? Math.min(1, Math.max(0, (atrPct * 1.4 - costPct) / (costPct * 5))) : 1;
  const dirLean = tanhClamp(trendSlope * 0.4 + momentumComposite * 0.35 + marketStructure * 0.25);
  const costAdjustedEdge = tanhClamp(dirLean * edgeRatio * 1.3);

  const features = new Float64Array([
    trendSlope,
    adxDirectional,
    momentumComposite,
    volumeFlow,
    marketStructure,
    mtfAgreement,
    srLocation,
    volatilityContext,
    entryTiming,
    costAdjustedEdge,
  ]);

  // Compute separate BUY, SELL, and NO TRADE scores (0..100) using RegimeWeights
  const w = regime.weights;
  const pillarWeights = [
    w.trend,           // 0 Trend
    w.trend * 0.8,     // 1 ADX Dir
    w.momentum,        // 2 Momentum
    hasRealVolume ? w.volume : 0.02, // 3 Volume Flow
    w.structure,       // 4 Market Structure
    w.mtf,             // 5 MTF
    w.meanReversion,   // 6 S/R Location
    w.structure * 0.6, // 7 Volatility/Squeeze
    w.meanReversion * 0.9, // 8 Entry Timing
    0.12,              // 9 Cost-Adjusted Edge
  ];

  let buySum = 0;
  let sellSum = 0;
  let maxW = 0;
  const supportingEvidence: string[] = [];
  const conflictingEvidence: string[] = [];

  for (let f = 0; f < FEATURE_COUNT; f++) {
    const val = features[f];
    const fw = pillarWeights[f];
    maxW += fw;
    if (val > 0) buySum += val * fw;
    else if (val < 0) sellSum += -val * fw;
  }

  const normDenom = maxW > 0 ? maxW : 1;
  const rawBuy = (buySum / normDenom) * 100;
  const rawSell = (sellSum / normDenom) * 100;

  // Penalize no-trade when directional conflict, low efficiency, or regime noTradeBias is high
  const dirConflict = Math.min(rawBuy, rawSell);
  const chopPenalty =
    regime.coarseRegime === 'CHOPPY / RANGE'
      ? 24
      : efficiencyRatio < 0.18
      ? 16
      : mtf.conflictDetected && !mtf.validatedReversalAllowed
      ? 12
      : 0;

  const buyScore = Math.round(Math.max(0, Math.min(100, rawBuy * 1.45 - rawSell * 0.35 - chopPenalty * 0.45)));
  const sellScore = Math.round(Math.max(0, Math.min(100, rawSell * 1.45 - rawBuy * 0.35 - chopPenalty * 0.45)));
  const rawNoTrade =
    17 + w.noTradeBias * 48 + dirConflict * 0.6 + chopPenalty - Math.abs(buyScore - sellScore) * 0.35;
  const noTradeScore = Math.round(Math.max(5, Math.min(95, rawNoTrade)));

  const bullLean = buyScore >= sellScore;
  for (let f = 0; f < FEATURE_COUNT; f++) {
    const v = features[f];
    if (Math.abs(v) < 0.18) continue;
    const aligned = bullLean ? v > 0 : v < 0;
    const label = `${FEATURE_NAMES[f]} (${v >= 0 ? '+' : ''}${v.toFixed(2)})`;
    if (aligned) supportingEvidence.push(label);
    else conflictingEvidence.push(label);
  }

  return {
    features,
    buyScore,
    sellScore,
    noTradeScore,
    supportingEvidence,
    conflictingEvidence,
  };
}

/**
 * Fast pre-computed causal series feature builder for Walk-Forward Purged & Embargoed ML Training.
 * Uses strictly causal rolling features up to bar `k` aligned with live OrthogonalFeatureVector semantics.
 */
function buildCausalSnapshotMatrix(
  rows: IndicatorRow[],
  candles: OHLCV[],
  hasRealVolume: boolean,
  market: MarketType,
  endIdx: number
): { X: Float64Array[]; y: Int8Array; validFrom: number } {
  const n = Math.min(rows.length, endIdx + 1);
  const validFrom = Math.min(35, Math.max(15, Math.floor(n * 0.15)));
  const X: Float64Array[] = new Array(n);
  const y = new Int8Array(n); // +1 = BULL_WIN, -1 = BEAR_WIN, 0 = NO_EDGE

  const horizon = 10;
  const costPct = getRoundTripTransactionCostPct(market) / 100;

  for (let i = 0; i < n; i++) {
    const r = rows[i];
    const prev = i > 0 ? rows[i - 1] : r;
    const p = r.close;
    const atr = r.atr ?? Math.max(r.high - r.low, p * 0.01);
    const safeAtr = atr > 0 ? atr : Math.max(p * 0.01, 1e-6);

    const e9 = r.ema9 ?? r.emaFast ?? p;
    const e21 = r.emaFast ?? p;
    const e50 = r.emaMid ?? e21;
    const e200 = r.emaSlow ?? e50;
    const emaSpread = ((e9 - e21) * 0.4 + (e21 - e50) * 0.35 + (e50 - e200) * 0.25) / safeAtr;
    const emaSlope = ((e21 - (prev.emaFast ?? e21)) / safeAtr) * 3.0;
    const st = r.supertrendBull !== undefined ? (r.supertrendBull ? 0.4 : -0.4) : 0;
    const donT =
      r.donM !== undefined
        ? p > r.donM && e21 >= r.donM * 0.995
          ? 0.35
          : p < r.donM && e21 <= r.donM * 1.005
          ? -0.35
          : 0
        : 0;
    const f0 = tanhClamp(emaSpread * 0.42 + emaSlope * 0.32 + st + donT);

    const adx = r.adx ?? 20;
    const dp = r.diPlus ?? 20;
    const dm = r.diMinus ?? 20;
    const dSum = dp + dm;
    const f1 = tanhClamp(
      (dSum > 0 ? (dp - dm) / dSum : 0) * (0.4 + 0.9 * Math.min(1, Math.max(0, (adx - 10) / 30))) * 1.6
    );

    const histNorm = r.macdHist !== undefined ? Math.max(-1.5, Math.min(1.5, (r.macdHist / safeAtr) * 3.0)) : 0;
    const rsi = r.rsi ?? 50;
    const rsiTerm = Math.max(-1, Math.min(1, (rsi - 50) / 25));
    const momAcc = r.momAccel !== undefined ? Math.max(-0.6, Math.min(0.6, r.momAccel / 4.0)) : 0;
    const f2 = tanhClamp(histNorm * 0.45 + rsiTerm * 0.35 + momAcc * 0.35);

    let f3 = 0;
    if (hasRealVolume) {
      const rv = r.relVol ?? 1;
      const dir = r.close > r.open ? 1 : r.close < r.open ? -1 : 0;
      const obvS = r.obv !== undefined && r.obvEma !== undefined ? (r.obv > r.obvEma ? 0.55 : -0.55) : 0;
      const obvD =
        r.obv !== undefined && prev.obv !== undefined
          ? r.obv > prev.obv
            ? 0.25
            : r.obv < prev.obv
            ? -0.25
            : 0
          : 0;
      f3 = tanhClamp(obvS + obvD + (rv > 1.15 ? dir * Math.min(0.65, (rv - 1) * 0.45) : 0));
    }

    // Causal market-structure & HH/HL proxy matching inference semantics
    let f4 = 0;
    if (r.brkUp) f4 += 0.55;
    else if (r.brkDn) f4 -= 0.55;
    if (r.donM !== undefined) f4 += p > r.donM ? 0.25 : -0.25;
    if (i >= 10) {
      const p5 = rows[i - 5];
      const p10 = rows[i - 10];
      if (r.high > p5.high && r.low > p5.low && p5.low >= p10.low) f4 += 0.3;
      else if (r.high < p5.high && r.low < p5.low && p5.high <= p10.high) f4 -= 0.3;
    }
    f4 = tanhClamp(f4);

    // Causal MTF / macro slope proxy (EMA21/50/200 stack)
    const f5 = tanhClamp(((e21 - e50) / safeAtr) * 0.25 + ((e50 - e200) / safeAtr) * 0.35 + (p > e200 ? 0.25 : -0.25));

    // Causal Donchian + EMA200 + RSI S/R proximity
    const dist200Causal = (p - e200) / safeAtr;
    let f6 = 0;
    if (r.donU !== undefined && r.donL !== undefined && r.donU > r.donL) {
      const pos = (p - r.donL) / (r.donU - r.donL); // 0 = near support, 1 = near resistance
      const srBias =
        dist200Causal >= -0.4 && dist200Causal <= 2.6 && rsi >= 44 && rsi <= 68
          ? 0.3
          : dist200Causal <= 0.4 && dist200Causal >= -2.6 && rsi >= 30 && rsi <= 54
          ? -0.3
          : 0;
      f6 = tanhClamp((0.5 - pos) * 0.75 + srBias + (r.brkUp ? 0.3 : r.brkDn ? -0.3 : 0));
    } else {
      f6 = tanhClamp((r.bbZ ?? 0) * -0.3);
    }

    // Volatility squeeze breakout + MACD/Volume reversal proxy
    let f7Raw = (r.brkUp ? 0.6 : r.brkDn ? -0.6 : 0) + (r.ttmSqueeze ? 0.25 * Math.sign(f0) : 0);
    if ((r.macdHist ?? 0) > (prev.macdHist ?? 0) && (!hasRealVolume || (r.relVol ?? 1) >= 1.15) && r.close > r.open) {
      f7Raw += 0.3;
    } else if ((r.macdHist ?? 0) < (prev.macdHist ?? 0) && (!hasRealVolume || (r.relVol ?? 1) >= 1.15) && r.close < r.open) {
      f7Raw -= 0.3;
    }
    const f7 = tanhClamp(f7Raw);

    // Causal Entry timing proxy aligned with EMA21 control & EMA200 macro headroom
    const dist21 = (p - e21) / safeAtr;
    const dist200 = (p - e200) / safeAtr;
    const f8 = tanhClamp(
      f0 > 0
        ? dist21 >= 0 && dist21 <= 3.0
          ? dist200 >= -0.5 && dist200 <= 3.0
            ? 0.65
            : dist200 > 3.8
            ? -0.35
            : 0.35
          : dist21 > 3.6 && rsi >= 76
          ? -0.75
          : dist21 < -0.3 && rsi < 42
          ? -0.55
          : 0
        : dist21 <= 0 && dist21 >= -3.0
        ? dist200 <= 0.5 && dist200 >= -2.7
          ? -0.65
          : dist200 < -3.6
          ? 0.35
          : -0.35
        : dist21 < -3.6 && rsi <= 24
        ? 0.75
        : dist21 > 0.3 && rsi > 58
        ? 0.45
        : 0
    );

    const atrPct = safeAtr / Math.max(p, 1e-8);
    const f9 = tanhClamp(Math.sign(f0 + f2) * (atrPct * 1.4 > costPct * 2 ? 0.6 : 0.1));

    X[i] = new Float64Array([f0, f1, f2, f3, f4, f5, f6, f7, f8, f9]);

    // Forward Triple-Barrier Label over [i+1 .. i+horizon] strictly for historical training rows (never read beyond purge boundary!)
    if (i + horizon <= endIdx) {
      const entry = candles[i + 1].open > 0 ? candles[i + 1].open : candles[i].close;
      const bullTp = entry + 2.0 * safeAtr;
      const bullSl = entry - 1.6 * safeAtr;
      const bearTp = Math.max(1e-6, entry - 2.0 * safeAtr);
      const bearSl = entry + 1.6 * safeAtr;

      let bullHit = 0; // +1 win, -1 loss
      let bearHit = 0;
      let maxFavLong = 0;
      let maxAdvLong = 0;
      for (let h = 1; h <= horizon; h++) {
        const bar = candles[i + h];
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
      if (bullHit === 0) {
        const endRet = (candles[i + horizon].close - entry) / entry - costPct;
        if (endRet > 0.4 * (safeAtr / entry) && maxFavLong > maxAdvLong) bullHit = 1;
      }
      if (bearHit === 0) {
        const endRet = (entry - candles[i + horizon].close) / entry - costPct;
        if (endRet > 0.4 * (safeAtr / entry) && maxAdvLong > maxFavLong) bearHit = 1;
      }

      if (bullHit === 1 && bearHit !== 1) y[i] = 1;
      else if (bearHit === 1 && bullHit !== 1) y[i] = -1;
      else y[i] = 0;
    }
  }

  return { X, y, validFrom };
}

interface GBDTStump {
  feat: number;
  thresh: number;
  aboveWeight: number;
  belowWeight: number;
}

interface TrainedBinaryHead {
  w: Float64Array;
  b: number;
  stumps: GBDTStump[];
  centroid: Float64Array;
  prior: number;
}

interface TrainedModels {
  dirModel: TrainedBinaryHead;  // P(BULL | MOVE) on {+1, -1}
  edgeModel: TrainedBinaryHead; // P(MOVE) on magnitude features across all bars
}

function sigmoid(z: number): number {
  if (z >= 20) return 0.9999999;
  if (z <= -20) return 0.0000001;
  return 1 / (1 + Math.exp(-z));
}

const GBDT_THRESHOLDS = [-0.45, -0.15, 0.15, 0.45];

/**
 * Column-major materialized slice for fast L2 Logistic + exact second-order Newton GBDT training.
 */
interface FoldTrainingCache {
  n: number;
  featCols: Float64Array[]; // FEATURE_COUNT x n
  binCols: Uint8Array; // flat FEATURE_COUNT * n (values 0..4 representing threshold buckets)
  weights: Float64Array; // causal recency * class-balance sample weights
}

function buildFoldTrainingCache(
  X: Float64Array[],
  indices: number[],
  absMode: boolean = false,
  recencyHalfLife: number = 140
): FoldTrainingCache {
  const n = indices.length;
  const featCols: Float64Array[] = new Array(FEATURE_COUNT);
  for (let f = 0; f < FEATURE_COUNT; f++) {
    featCols[f] = new Float64Array(n);
  }
  const binCols = new Uint8Array(FEATURE_COUNT * n);
  const weights = new Float64Array(n);
  const maxIdx = n > 0 ? indices[n - 1] : 0;
  const decayK = Math.LN2 / Math.max(40, recencyHalfLife);

  const col0 = featCols[0], col1 = featCols[1], col2 = featCols[2], col3 = featCols[3], col4 = featCols[4];
  const col5 = featCols[5], col6 = featCols[6], col7 = featCols[7], col8 = featCols[8], col9 = featCols[9];

  for (let k = 0; k < n; k++) {
    const srcIdx = indices[k];
    const row = X[srcIdx];
    weights[k] = Math.exp(-decayK * Math.max(0, maxIdx - srcIdx));

    if (absMode) {
      col0[k] = Math.abs(row[0]); col1[k] = Math.abs(row[1]); col2[k] = Math.abs(row[2]); col3[k] = Math.abs(row[3]); col4[k] = Math.abs(row[4]);
      col5[k] = Math.abs(row[5]); col6[k] = Math.abs(row[6]); col7[k] = Math.abs(row[7]); col8[k] = Math.abs(row[8]); col9[k] = Math.abs(row[9]);
    } else {
      col0[k] = row[0]; col1[k] = row[1]; col2[k] = row[2]; col3[k] = row[3]; col4[k] = row[4];
      col5[k] = row[5]; col6[k] = row[6]; col7[k] = row[7]; col8[k] = row[8]; col9[k] = row[9];
    }
  }

  // Classify each feature column into 5 threshold buckets: 0 (<-0.45), 1 (<-0.15), 2 (<0.15), 3 (<0.45), 4 (>=0.45)
  for (let f = 0; f < FEATURE_COUNT; f++) {
    const col = featCols[f];
    const base = f * n;
    for (let k = 0; k < n; k++) {
      const val = col[k];
      binCols[base + k] = val < -0.45 ? 0 : val < -0.15 ? 1 : val < 0.15 ? 2 : val < 0.45 ? 3 : 4;
    }
  }

  return { n, featCols, binCols, weights };
}

function fitBinaryHeadFast(
  cache: FoldTrainingCache,
  ySlice: Uint8Array,
  baseRate: number,
  l2Reg: number = 1.15,
  epochs: number = 22,
  gbdtRounds: number = 2,
  balanceClasses: boolean = false
): TrainedBinaryHead {
  const n = cache.n;
  const w = new Float64Array(FEATURE_COUNT);
  const centroid = new Float64Array(FEATURE_COUNT);
  const effectivePrior = balanceClasses ? 0.5 : baseRate;
  const bInit = Math.log(effectivePrior / (1 - effectivePrior));
  let b = bInit;
  if (n < 12) return { w, b, stumps: [], centroid, prior: effectivePrior };

  let posCount = 0;
  let negCount = 0;
  for (let k = 0; k < n; k++) {
    if (ySlice[k] === 1) posCount++;
    else negCount++;
  }
  const posScale = balanceClasses && posCount > 0 && negCount > 0 ? n / (2 * posCount) : 1;
  const negScale = balanceClasses && posCount > 0 && negCount > 0 ? n / (2 * negCount) : 1;

  const sampleW = new Float64Array(n);
  let wTotal = 0;
  for (let k = 0; k < n; k++) {
    const sw = cache.weights[k] * (ySlice[k] === 1 ? posScale : negScale);
    sampleW[k] = sw;
    wTotal += sw;
  }
  const normScale = wTotal > 0 ? n / wTotal : 1;
  for (let k = 0; k < n; k++) sampleW[k] *= normScale;

  const c0 = cache.featCols[0], c1 = cache.featCols[1], c2 = cache.featCols[2], c3 = cache.featCols[3], c4 = cache.featCols[4];
  const c5 = cache.featCols[5], c6 = cache.featCols[6], c7 = cache.featCols[7], c8 = cache.featCols[8], c9 = cache.featCols[9];

  const posCentroid = new Float64Array(FEATURE_COUNT);
  const negCentroid = new Float64Array(FEATURE_COUNT);
  let posW = 0;
  let negW = 0;
  for (let k = 0; k < n; k++) {
    const sw = sampleW[k];
    const target = ySlice[k] === 1 ? posCentroid : negCentroid;
    if (ySlice[k] === 1) posW += sw;
    else negW += sw;
    target[0] += sw * c0[k]; target[1] += sw * c1[k]; target[2] += sw * c2[k]; target[3] += sw * c3[k]; target[4] += sw * c4[k];
    target[5] += sw * c5[k]; target[6] += sw * c6[k]; target[7] += sw * c7[k]; target[8] += sw * c8[k]; target[9] += sw * c9[k];
  }
  if (posW > 0 && negW > 0) {
    let norm = 0;
    for (let f = 0; f < FEATURE_COUNT; f++) {
      centroid[f] = posCentroid[f] / posW - (balanceClasses ? negCentroid[f] / negW : 0);
      norm += centroid[f] * centroid[f];
    }
    const mag = Math.sqrt(norm);
    if (mag > 1e-6) {
      for (let f = 0; f < FEATURE_COUNT; f++) centroid[f] /= mag;
    }
  }

  const invN = 1 / n;
  const zArr = new Float64Array(n);
  const gradW = new Float64Array(FEATURE_COUNT);
  const mW = new Float64Array(FEATURE_COUNT);
  let mB = 0;
  const beta = 0.55;
  const lr = 0.16;

  for (let ep = 0; ep < epochs; ep++) {
    const w0 = w[0], w1 = w[1], w2 = w[2], w3 = w[3], w4 = w[4];
    const w5 = w[5], w6 = w[6], w7 = w[7], w8 = w[8], w9 = w[9];
    let gw0 = 0, gw1 = 0, gw2 = 0, gw3 = 0, gw4 = 0;
    let gw5 = 0, gw6 = 0, gw7 = 0, gw8 = 0, gw9 = 0;
    let gradB = 0;

    for (let k = 0; k < n; k++) {
      const z =
        b +
        w0 * c0[k] + w1 * c1[k] + w2 * c2[k] + w3 * c3[k] + w4 * c4[k] +
        w5 * c5[k] + w6 * c6[k] + w7 * c7[k] + w8 * c8[k] + w9 * c9[k];
      zArr[k] = z;
      const err = (sigmoid(z) - ySlice[k]) * sampleW[k];
      gradB += err;
      gw0 += err * c0[k]; gw1 += err * c1[k]; gw2 += err * c2[k]; gw3 += err * c3[k]; gw4 += err * c4[k];
      gw5 += err * c5[k]; gw6 += err * c6[k]; gw7 += err * c7[k]; gw8 += err * c8[k]; gw9 += err * c9[k];
    }

    gradW[0] = gw0; gradW[1] = gw1; gradW[2] = gw2; gradW[3] = gw3; gradW[4] = gw4;
    gradW[5] = gw5; gradW[6] = gw6; gradW[7] = gw7; gradW[8] = gw8; gradW[9] = gw9;

    const step = lr / (1 + ep * 0.08);
    mB = beta * mB + (1 - beta) * (gradB * invN + 0.35 * (b - bInit));
    b -= step * mB;
    for (let f = 0; f < FEATURE_COUNT; f++) {
      const g = gradW[f] * invN + l2Reg * w[f];
      mW[f] = beta * mW[f] + (1 - beta) * g;
      w[f] -= step * mW[f];
    }
  }

  // Constrained second-order Newton GBDT Stumps via O(N) 5-bin histogram scan per feature
  const stumps: GBDTStump[] = [];
  if (n >= 24 && gbdtRounds > 0) {
    const scores = new Float64Array(n);
    scores.fill(bInit);
    const grad = new Float64Array(n);
    const hess = new Float64Array(n);
    const histG = new Float64Array(5);
    const histH = new Float64Array(5);
    const histC = new Int32Array(5);
    const lambda = 28.0;
    const shrinkage = 0.18;
    const minChild = Math.max(10, Math.floor(n * 0.14));
    const binCols = cache.binCols;

    for (let r = 0; r < gbdtRounds; r++) {
      let totalG = 0;
      let totalH = 0;
      for (let k = 0; k < n; k++) {
        const p = sigmoid(scores[k]);
        const sw = sampleW[k];
        const g = (ySlice[k] - p) * sw;
        const h = Math.max(0.01, p * (1 - p)) * sw;
        grad[k] = g;
        hess[k] = h;
        totalG += g;
        totalH += h;
      }

      const rootGain = (totalG * totalG) / (totalH + lambda);
      let bestFeat = 0;
      let bestThresh = 0;
      let bestGain = 0;
      let bestAboveW = 0;
      let bestBelowW = 0;

      for (let f = 0; f < FEATURE_COUNT; f++) {
        histG.fill(0);
        histH.fill(0);
        histC.fill(0);
        const base = f * n;
        for (let k = 0; k < n; k++) {
          const bIdx = binCols[base + k];
          histG[bIdx] += grad[k];
          histH[bIdx] += hess[k];
          histC[bIdx]++;
        }

        let sumGAbove = 0;
        let sumHAbove = 0;
        let cntAbove = 0;
        for (let t = 3; t >= 0; t--) {
          sumGAbove += histG[t + 1];
          sumHAbove += histH[t + 1];
          cntAbove += histC[t + 1];
          const cntBelow = n - cntAbove;
          if (cntAbove < minChild || cntBelow < minChild) continue;

          const sumGBelow = totalG - sumGAbove;
          const sumHBelow = totalH - sumHAbove;
          const gain =
            (sumGAbove * sumGAbove) / (sumHAbove + lambda) +
            (sumGBelow * sumGBelow) / (sumHBelow + lambda) -
            rootGain;

          if (gain > bestGain) {
            bestGain = gain;
            bestFeat = f;
            bestThresh = GBDT_THRESHOLDS[t];
            bestAboveW = Math.max(-0.55, Math.min(0.55, sumGAbove / (sumHAbove + lambda))) * shrinkage;
            bestBelowW = Math.max(-0.55, Math.min(0.55, sumGBelow / (sumHBelow + lambda))) * shrinkage;
          }
        }
      }

      if (bestGain <= 0.65) break;
      stumps.push({
        feat: bestFeat,
        thresh: bestThresh,
        aboveWeight: bestAboveW,
        belowWeight: bestBelowW,
      });

      const col = cache.featCols[bestFeat];
      for (let k = 0; k < n; k++) {
        scores[k] += col[k] >= bestThresh ? bestAboveW : bestBelowW;
      }
    }
  }

  return { w, b, stumps, centroid, prior: effectivePrior };
}

function predictHead(head: TrainedBinaryHead, x: Float64Array, absMode: boolean = false): number {
  let logit = head.b;
  let dot = 0;
  let xNormSq = 0;
  for (let f = 0; f < FEATURE_COUNT; f++) {
    const xf = absMode ? Math.abs(x[f]) : x[f];
    logit += head.w[f] * xf;
    dot += head.centroid[f] * xf;
    xNormSq += xf * xf;
  }

  const baseLogit = Math.log(head.prior / (1 - head.prior));
  let gbdtLogit = baseLogit;
  for (let i = 0; i < head.stumps.length; i++) {
    const s = head.stumps[i];
    const xf = absMode ? Math.abs(x[s.feat]) : x[s.feat];
    gbdtLogit += xf >= s.thresh ? s.aboveWeight : s.belowWeight;
  }

  const invXNorm = xNormSq > 1e-6 ? 1 / Math.sqrt(xNormSq) : 0;
  const pCos = sigmoid(baseLogit + dot * invXNorm * 0.85);

  return 0.55 * sigmoid(logit) + 0.27 * sigmoid(gbdtLogit) + 0.18 * pCos;
}

function predictModels(
  models: TrainedModels,
  x: Float64Array
): { pEdge: number; pBullCond: number; pBuy: number; pSell: number; pNoTrade: number } {
  const pEdge = Math.max(0.15, Math.min(0.88, predictHead(models.edgeModel, x, true)));
  const pBullCond = Math.max(0.08, Math.min(0.92, predictHead(models.dirModel, x, false)));
  const pBuy = pEdge * pBullCond;
  const pSell = pEdge * (1 - pBullCond);
  const pNoTrade = Math.max(0.05, 1 - pEdge);
  return { pEdge, pBullCond, pBuy, pSell, pNoTrade };
}

/**
 * Trains & evaluates causal Walk-Forward Purged+Embargoed ML Ensemble strictly on historical bars `<= endIdx`.
 * Never uses random train/test splits and strictly purges forward label overlap + embargo.
 */
export function runWalkForwardMLPredictor(
  endIdx: number,
  rows: IndicatorRow[],
  candles: OHLCV[],
  currentOrtho: OrthogonalFeatureVector,
  hasRealVolume: boolean,
  market: MarketType,
  expectedMoveAbsPct: number
): { mlMetrics: MLPredictionMetrics; probabilities: SignalProbabilities } {
  const HORIZON = 10;
  const EMBARGO = 2;
  const PURGE_GAP = HORIZON + EMBARGO;

  const { X, y, validFrom } = buildCausalSnapshotMatrix(rows, candles, hasRealVolume, market, endIdx);
  const trainMaxIdx = endIdx - PURGE_GAP;
  const availableTrainCount = Math.max(0, trainMaxIdx - validFrom + 1);

  // Fallback baseline when insufficient history exists for OOS walk-forward splits
  if (availableTrainCount < 45) {
    const rawBuyNorm = currentOrtho.buyScore / 100;
    const rawSellNorm = currentOrtho.sellScore / 100;
    const rawNoTradeNorm = currentOrtho.noTradeScore / 100;
    const denom = rawBuyNorm + rawSellNorm + rawNoTradeNorm || 1;
    const buyProbability = Math.round((rawBuyNorm / denom) * 100);
    const sellProbability = Math.round((rawSellNorm / denom) * 100);
    const noTradeProbability = Math.max(0, 100 - buyProbability - sellProbability);

    const predictedDirection: SignalProbabilities['predictedDirection'] =
      noTradeProbability >= Math.max(buyProbability, sellProbability) || Math.abs(buyProbability - sellProbability) < 10
        ? 'NO TRADE'
        : buyProbability > sellProbability
        ? 'BUY'
        : 'SELL';

    const dirProb = predictedDirection === 'BUY' ? buyProbability : predictedDirection === 'SELL' ? sellProbability : 0;
    const costPct = getRoundTripTransactionCostPct(market);
    const expectedMovePct =
      predictedDirection === 'NO TRADE'
        ? 0
        : Number(Math.max(0, (dirProb / 100) * expectedMoveAbsPct - costPct).toFixed(2));

    const topFeatures: FeatureImportanceItem[] = Array.from({ length: FEATURE_COUNT }, (_, idx) => {
      const direction: FeatureImportanceItem['direction'] =
        currentOrtho.features[idx] > 0.15 ? 'bullish' : currentOrtho.features[idx] < -0.15 ? 'bearish' : 'neutral';
      return {
        name: FEATURE_NAMES[idx],
        importance: Math.round(Math.min(100, Math.abs(currentOrtho.features[idx]) * 100)),
        direction,
      };
    })
      .sort((a, b) => b.importance - a.importance)
      .slice(0, 5);

    return {
      mlMetrics: {
        enabled: false,
        modelType: 'Factorized Walk-Forward Purged Edge x Direction Ensemble (Warmup)',
        sampleCount: availableTrainCount,
        oosSamples: 0,
        oosAccuracy: 0,
        inSampleAccuracy: 0,
        overfittingGap: 0,
        overfitRisk: 'LOW',
        brierScore: 0.25,
        mlBuyProb: buyProbability,
        mlSellProb: sellProbability,
        mlNoTradeProb: noTradeProbability,
        topFeatures,
      },
      probabilities: {
        buyProbability,
        sellProbability,
        noTradeProbability,
        predictedDirection,
        expectedMovePct,
        signalStrength: Math.round(Math.max(currentOrtho.buyScore, currentOrtho.sellScore)),
        buyScore: currentOrtho.buyScore,
        sellScore: currentOrtho.sellScore,
        noTradeScore: currentOrtho.noTradeScore,
        supportingEvidence: currentOrtho.supportingEvidence,
        conflictingEvidence: currentOrtho.conflictingEvidence,
      },
    };
  }

  // Chronological Purged Walk-Forward Folds (expanding train window + embargoed unseen test blocks)
  const foldCount = 3;
  const oosWindowStart = validFrom + Math.floor(availableTrainCount * 0.45);
  const oosSpan = trainMaxIdx - oosWindowStart + 1;
  const foldLen = Math.max(8, Math.floor(oosSpan / foldCount));

  let oosTotal = 0;
  let oosDirTotal = 0;
  let oosDirCorrect = 0;
  let oosHighConvTotal = 0;
  let oosHighConvCorrect = 0;
  let oosBrierSum = 0;

  let isDirTotal = 0;
  let isDirCorrect = 0;
  let isHighConvTotal = 0;
  let isHighConvCorrect = 0;

  let oosDirProbSum = 0;
  let oosDirWinSum = 0;

  const fitSliceModels = (trainEnd: number, rounds: number): TrainedModels => {
    const allIndices: number[] = [];
    const dirIndices: number[] = [];
    const len = trainEnd - validFrom + 1;
    const yEdgeSlice = new Uint8Array(len);
    const yDirList: number[] = [];
    let edgePos = 0;
    let bullPos = 0;

    for (let k = validFrom, idx = 0; k <= trainEnd; k++, idx++) {
      allIndices.push(k);
      if (y[k] !== 0) {
        yEdgeSlice[idx] = 1;
        edgePos++;
        dirIndices.push(k);
        const isBull = y[k] === 1 ? 1 : 0;
        yDirList.push(isBull);
        if (isBull === 1) bullPos++;
      }
    }

    const edgePrior = Math.max(0.12, Math.min(0.88, edgePos / Math.max(1, len)));
    const bullPrior = Math.max(0.12, Math.min(0.88, bullPos / Math.max(1, dirIndices.length)));

    const edgeCache = buildFoldTrainingCache(X, allIndices, true, 160);
    const dirCache = buildFoldTrainingCache(X, dirIndices, false, 120);
    const yDirSlice = Uint8Array.from(yDirList);

    const edgeModel = fitBinaryHeadFast(edgeCache, yEdgeSlice, edgePrior, 1.25, 20, Math.min(2, rounds), false);
    const dirModel = fitBinaryHeadFast(dirCache, yDirSlice, bullPrior, 1.15, 22, Math.min(2, rounds), true);

    return { edgeModel, dirModel };
  };

  for (let f = 0; f < foldCount; f++) {
    const testStart = oosWindowStart + f * foldLen;
    const testEnd = f === foldCount - 1 ? trainMaxIdx : Math.min(trainMaxIdx, testStart + foldLen - 1);
    const purgedTrainEnd = testStart - PURGE_GAP;
    if (purgedTrainEnd - validFrom < 24 || testEnd < testStart) continue;

    const foldModels = fitSliceModels(purgedTrainEnd, 2);

    if (f === foldCount - 1) {
      for (let k = validFrom; k <= purgedTrainEnd; k++) {
        const actual = y[k];
        if (actual === 0) continue;
        const pred = predictModels(foldModels, X[k]);
        const predBull = pred.pBullCond >= 0.5;
        isDirTotal++;
        if ((predBull && actual === 1) || (!predBull && actual === -1)) {
          isDirCorrect++;
        }
        if (Math.abs(pred.pBullCond - 0.5) >= 0.08 && pred.pEdge >= 0.48) {
          isHighConvTotal++;
          if ((predBull && actual === 1) || (!predBull && actual === -1)) {
            isHighConvCorrect++;
          }
        }
      }
    }

    for (let k = testStart; k <= testEnd; k++) {
      const pred = predictModels(foldModels, X[k]);
      const actual = y[k];

      const actualBuy = actual === 1 ? 1 : 0;
      const actualSell = actual === -1 ? 1 : 0;
      const actualNoTrade = actual === 0 ? 1 : 0;
      oosBrierSum +=
        ((pred.pBuy - actualBuy) ** 2 +
          (pred.pSell - actualSell) ** 2 +
          (pred.pNoTrade - actualNoTrade) ** 2) /
        3;
      oosTotal++;

      if (actual !== 0) {
        const predBull = pred.pBullCond >= 0.5;
        oosDirTotal++;
        if ((predBull && actual === 1) || (!predBull && actual === -1)) {
          oosDirCorrect++;
        }
        if (Math.abs(pred.pBullCond - 0.5) >= 0.08 && pred.pEdge >= 0.48) {
          oosHighConvTotal++;
          if ((predBull && actual === 1) || (!predBull && actual === -1)) {
            oosHighConvCorrect++;
          }
        }
        oosDirProbSum += predBull ? pred.pBullCond : 1 - pred.pBullCond;
        oosDirWinSum += (predBull && actual === 1) || (!predBull && actual === -1) ? 1 : 0;
      }
    }
  }

  // Final causal production model trained on all purged historical bars [validFrom .. trainMaxIdx]
  const fullModels = fitSliceModels(trainMaxIdx, 2);

  // Strictly apples-to-apples IS vs OOS directional precision (prefer high-conviction slice when >= 12 samples exist in both)
  const useHighConv = oosHighConvTotal >= 12 && isHighConvTotal >= 12;
  const oosAccuracyRaw = useHighConv
    ? (oosHighConvCorrect / oosHighConvTotal) * 100
    : oosDirTotal > 0
    ? (oosDirCorrect / oosDirTotal) * 100
    : 50;
  const inSampleAccuracyRaw = useHighConv
    ? (isHighConvCorrect / isHighConvTotal) * 100
    : isDirTotal > 0
    ? (isDirCorrect / isDirTotal) * 100
    : oosAccuracyRaw;

  const oosAccuracy = Number(oosAccuracyRaw.toFixed(1));
  const inSampleAccuracy = Number(inSampleAccuracyRaw.toFixed(1));
  const overfittingGap = Number((inSampleAccuracy - oosAccuracy).toFixed(1));
  const overfitRisk: MLPredictionMetrics['overfitRisk'] =
    overfittingGap > 14 ? 'HIGH' : overfittingGap > 7 ? 'MODERATE' : 'LOW';
  const brierScore = oosTotal > 0 ? Number((oosBrierSum / oosTotal).toFixed(3)) : 0.25;

  // Predict on current bar using full orthogonal feature vector
  const rawPred = predictModels(fullModels, currentOrtho.features);

  // Empirical OOS directional calibration shrinkage
  const dirCalFactor =
    oosDirTotal >= 15 && oosDirProbSum > 0.5
      ? Math.max(0.72, Math.min(1.12, oosDirWinSum / oosDirProbSum))
      : 0.94;
  const edgeSpread = rawPred.pBullCond - 0.5;
  const calBullCond = Math.max(0.08, Math.min(0.92, 0.5 + edgeSpread * dirCalFactor));
  const calBuy = rawPred.pEdge * calBullCond;
  const calSell = rawPred.pEdge * (1 - calBullCond);
  const calNoTrade = Math.max(0.06, 1 - rawPred.pEdge);

  const mlBuyProb = Math.round(calBuy * 100);
  const mlSellProb = Math.round(calSell * 100);
  const mlNoTradeProb = Math.max(0, 100 - mlBuyProb - mlSellProb);

  const mlAuthority = overfitRisk === 'HIGH' ? 0.30 : overfitRisk === 'MODERATE' ? 0.50 : 0.65;

  // Blend empirical ML calibrated probabilities with structural/regime feature probabilities
  const featDenom = currentOrtho.buyScore + currentOrtho.sellScore + currentOrtho.noTradeScore || 1;
  const featBuy = (currentOrtho.buyScore / featDenom) * 100;
  const featSell = (currentOrtho.sellScore / featDenom) * 100;
  const featNoTrade = (currentOrtho.noTradeScore / featDenom) * 100;

  let buyProbability = Math.round(mlAuthority * mlBuyProb + (1 - mlAuthority) * featBuy);
  let sellProbability = Math.round(mlAuthority * mlSellProb + (1 - mlAuthority) * featSell);
  let noTradeProbability = Math.max(0, 100 - buyProbability - sellProbability);

  const totalProb = buyProbability + sellProbability + noTradeProbability || 1;
  buyProbability = Math.round((buyProbability / totalProb) * 100);
  sellProbability = Math.round((sellProbability / totalProb) * 100);
  noTradeProbability = Math.max(0, 100 - buyProbability - sellProbability);

  const blendedNoTrade = Math.round(0.5 * noTradeProbability + 0.5 * featNoTrade);
  const predictedDirection: SignalProbabilities['predictedDirection'] =
    blendedNoTrade >= Math.max(buyProbability, sellProbability) || Math.abs(buyProbability - sellProbability) < 8
      ? 'NO TRADE'
      : buyProbability > sellProbability
      ? 'BUY'
      : 'SELL';

  const winEdgeProb =
    predictedDirection === 'BUY' ? buyProbability : predictedDirection === 'SELL' ? sellProbability : 0;
  const costPct = getRoundTripTransactionCostPct(market);
  const expectedMovePct =
    predictedDirection === 'NO TRADE'
      ? 0
      : Number(Math.max(0, (winEdgeProb / 100) * expectedMoveAbsPct - costPct).toFixed(2));

  // Feature Importance from Logistic |w| + GBDT gain-split frequencies
  const rawImp = new Float64Array(FEATURE_COUNT);
  let impMax = 0;
  for (let f = 0; f < FEATURE_COUNT; f++) {
    const wMag = Math.abs(fullModels.dirModel.w[f]) + 0.35 * Math.abs(fullModels.edgeModel.w[f]);
    let stumpCount = 0;
    for (const s of fullModels.dirModel.stumps) if (s.feat === f) stumpCount++;
    for (const s of fullModels.edgeModel.stumps) if (s.feat === f) stumpCount++;
    rawImp[f] = wMag + stumpCount * 0.2;
    if (rawImp[f] > impMax) impMax = rawImp[f];
  }

  const topFeatures: FeatureImportanceItem[] = Array.from({ length: FEATURE_COUNT }, (_, f) => {
    const direction: FeatureImportanceItem['direction'] =
      currentOrtho.features[f] > 0.15 ? 'bullish' : currentOrtho.features[f] < -0.15 ? 'bearish' : 'neutral';
    return {
      name: FEATURE_NAMES[f],
      importance: impMax > 0 ? Math.round((rawImp[f] / impMax) * 100) : 0,
      direction,
    };
  })
    .sort((a, b) => b.importance - a.importance)
    .slice(0, 5);

  return {
    mlMetrics: {
      enabled: true,
      modelType: 'Walk-Forward Purged Edge x Direction (L2 Logistic + Newton GBDT)',
      sampleCount: availableTrainCount,
      oosSamples: oosTotal,
      oosAccuracy,
      inSampleAccuracy,
      overfittingGap,
      overfitRisk,
      brierScore,
      mlBuyProb,
      mlSellProb,
      mlNoTradeProb,
      topFeatures,
    },
    probabilities: {
      buyProbability,
      sellProbability,
      noTradeProbability,
      predictedDirection,
      expectedMovePct,
      signalStrength: Math.round(Math.max(currentOrtho.buyScore, currentOrtho.sellScore)),
      buyScore: currentOrtho.buyScore,
      sellScore: currentOrtho.sellScore,
      noTradeScore: currentOrtho.noTradeScore,
      supportingEvidence: currentOrtho.supportingEvidence,
      conflictingEvidence: currentOrtho.conflictingEvidence,
    },
  };
}
