import {
  OHLCV,
  IndicatorRow,
  EvaluationResult,
  FibLevels,
  VolumeProfileResult,
  CandlestickPatterns,
  MarketType,
  Timeframe,
  SignalType,
  BacktestResult,
  MarketRegime,
  DetailedMarketRegime,
  ConvictionGrade,
  HTFBias,
  DeskSummary,
  TradeStyle,
  SetupType,
  MarketStructureAnalysis,
  MTFAnalysis,
  RegimeAnalysis,
  SignalProbabilities,
  MLPredictionMetrics,
  FalseSignalReport,
  FrameworkBreakdown,
  MarketContext,
  PocZoneState,
  ReversalSignalDetails,
  WeightedIndicatorBreakdown,
  ConfidenceCalibrationReport,
  SelfLearningReport,
  SignalComparisonTally,
} from '../types/market';
import { validateAndCleanCandles } from './dataValidation';
import { analyzeMarketStructureAt } from './marketStructure';
import { detectMarketRegime } from './regimeDetector';
import { analyzeMultiTimeframe, resampleCandlesOHLCV } from './mtfAnalyzer';
import { extractOrthogonalFeaturesAt, runWalkForwardMLPredictor, alignProbabilitiesToSignalTally } from './mlPredictor';
import { runInstitutionalBacktest } from './backtester';
import { passesPrecisionFilter, hasHardRiskWarnings } from './precisionFilter';
import {
  estimateCausalCategoryPrior,
  evaluateWeightedIndicatorsAt,
} from './indicatorWeights';
import {
  predictHorizonCalibratedMove,
  resolveHorizonBarsCount,
  resolveStructuralProjectedTarget,
  runSelfLearningValidation,
} from './calibrationEngine';
import {
  compute52wAndMomentumAt,
  compute52wAndMomentumSeries,
  computeMarketContextAt,
  computeRelativeStrengthAt,
  MARKET_ALPHA_DEFAULTS,
  MarketBenchmarkData,
  RelativeStrengthSnapshot,
} from './marketContext';

export const CFG = {
  MIN_BARS: 100,
  PERIOD: '2y',
  INTERVAL: '1d',
  EMA_FAST: 21,
  EMA_MID: 50,
  EMA_SLOW: 200,
  DONCHIAN_N: 20,
  RSI_LEN: 14,
  ADX_LEN: 14,
  BB_LEN: 20,
  BB_MULT: 2.0,
  MACD_FAST: 12,
  MACD_SLOW: 26,
  MACD_SIGNAL: 9,
  VOL_MA_LEN: 20,
  VWAP_LEN: 20,
  FIB_LOOKBACK: 60,
  VP_BINS: 24,
  VP_LOOKBACK: 90,
  BREAKOUT_N: 20,
};

export interface AlphaFeatureFlags {
  enableRelativeStrength: boolean;
  enableMarketRegimeGate: boolean;
  enable52wAndMomentum12_1: boolean;
}

export const FEATURE_FLAGS: AlphaFeatureFlags = {
  // Verified via scripts/forwardEval.ts (live Yahoo 14d OOS across 10 liquid equities):
  // All three sources improve hit rate individually and reach peak performance combined (52.11% -> 54.93%).
  enableRelativeStrength: true,
  enableMarketRegimeGate: true,
  enable52wAndMomentum12_1: true,
};

export const ALPHA_WEIGHTS = {
  RS_LOOKBACK_DAYS: MARKET_ALPHA_DEFAULTS.RS_LOOKBACK_DAYS,
  RS_RATIO_HIGH_LOOKBACK: MARKET_ALPHA_DEFAULTS.RS_RATIO_HIGH_LOOKBACK,
  RS_RATIO_NEAR_HIGH_PCT: MARKET_ALPHA_DEFAULTS.RS_RATIO_NEAR_HIGH_PCT,
  RS_STRONG_THRESHOLD: 0.25,
  RS_NEG_THRESHOLD: -0.25,
  RS_POS_BONUS: 0.45,
  RS_NEG_PENALTY: 0.45,
  RISK_OFF_LONG_PENALTY: 0.6,
  RISK_ON_SHORT_PENALTY: 0.9,
  HIGH_52W_NEAR_THRESHOLD: -0.05,
  HIGH_52W_DEEP_OFF_THRESHOLD: -0.3,
  MOM_12_1_STRONG_POS: 0.15,
  MOM_12_1_STRONG_NEG: -0.15,
  MOM_52W_BONUS: 0.3,
};

export interface EvaluationAlphaOptions {
  benchmarkContext?: MarketBenchmarkData;
  featureFlags?: Partial<AlphaFeatureFlags>;
  holdDays?: number;
}

/**
 * Institutional SMA-seeded Exponential Moving Average
 */
export function calculateEMA(values: number[], length: number): (number | undefined)[] {
  const n = values.length;
  const result: (number | undefined)[] = new Array(n).fill(undefined);
  if (n === 0 || length <= 0) return result;

  const alpha = 2 / (length + 1);
  let sum = 0;
  let prev = values[0];

  for (let i = 0; i < n; i++) {
    if (i < length) {
      sum += values[i];
      prev = sum / (i + 1);
    } else {
      prev = alpha * values[i] + (1 - alpha) * prev;
    }
    result[i] = prev;
  }
  return result;
}

/**
 * Simple Moving Average (strict rolling O(N))
 */
export function calculateSMA(values: number[], length: number): (number | undefined)[] {
  const n = values.length;
  const result: (number | undefined)[] = new Array(n).fill(undefined);
  if (n === 0 || length <= 0) return result;

  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += values[i];
    if (i >= length) {
      sum -= values[i - length];
    }
    if (i >= length - 1) {
      result[i] = sum / length;
    }
  }
  return result;
}

function computeLastEMA(values: number[], length: number): number | undefined {
  const n = values.length;
  if (n === 0 || length <= 0) return undefined;
  const alpha = 2 / (length + 1);
  let sum = 0;
  let prev = values[0];
  for (let i = 0; i < n; i++) {
    if (i < length) {
      sum += values[i];
      prev = sum / (i + 1);
    } else {
      prev = alpha * values[i] + (1 - alpha) * prev;
    }
  }
  return prev;
}

function computeLastSMA(values: number[], length: number): number | undefined {
  const n = values.length;
  if (n < length || length <= 0) return undefined;
  let sum = 0;
  for (let i = n - length; i < n; i++) {
    sum += values[i];
  }
  return sum / length;
}

/**
 * Wilder Moving Average (alpha = 1/length, SMA-seeded when sufficient bars exist)
 */
export function calculateWilder(values: number[], length: number, startIdx: number = 0): (number | undefined)[] {
  const n = values.length;
  const result: (number | undefined)[] = new Array(n).fill(undefined);
  if (n <= startIdx || length <= 0) return result;

  const alpha = 1 / length;
  let sum = 0;
  let prev = values[startIdx];

  for (let i = startIdx; i < n; i++) {
    const count = i - startIdx + 1;
    if (count <= length) {
      sum += values[i];
      prev = sum / count;
    } else {
      prev = alpha * values[i] + (1 - alpha) * prev;
    }
    result[i] = prev;
  }
  return result;
}

/**
 * Relative Strength Index (RSI 14) with Wilder smoothing
 */
export function calculateRSI(closes: number[], length: number = CFG.RSI_LEN): (number | undefined)[] {
  const n = closes.length;
  const result: (number | undefined)[] = new Array(n).fill(undefined);
  if (n <= 1) return result;

  const gains: number[] = new Array(n).fill(0);
  const losses: number[] = new Array(n).fill(0);

  for (let i = 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains[i] = diff;
    else losses[i] = -diff;
  }

  const avgGain = calculateWilder(gains, length, 1);
  const avgLoss = calculateWilder(losses, length, 1);

  // First valid RSI is at index `length` (needs `length` price changes). Earlier bars would be
  // partial-window averages (e.g. RSI = 0 or 100 on bar 1) that are not real RSI readings.
  for (let i = length; i < n; i++) {
    const g = avgGain[i];
    const l = avgLoss[i];
    if (g !== undefined && l !== undefined) {
      if (l === 0) {
        result[i] = g > 0 ? 100 : 50;
      } else {
        const rs = g / l;
        result[i] = 100 - 100 / (1 + rs);
      }
    }
  }
  return result;
}

/**
 * Stochastic RSI (14, 14, 3, 3) -> %K and %D
 */
export function calculateStochRSI(
  rsiSeries: (number | undefined)[],
  stochLen: number = 14,
  kSmooth: number = 3,
  dSmooth: number = 3
): { k: (number | undefined)[]; d: (number | undefined)[] } {
  const n = rsiSeries.length;
  const rawK: (number | undefined)[] = new Array(n).fill(undefined);
  const kOut: (number | undefined)[] = new Array(n).fill(undefined);
  const dOut: (number | undefined)[] = new Array(n).fill(undefined);

  for (let i = 0; i < n; i++) {
    if (rsiSeries[i] === undefined) continue;
    const start = Math.max(0, i - stochLen + 1);
    let minR = Infinity;
    let maxR = -Infinity;
    let cnt = 0;
    for (let k = start; k <= i; k++) {
      const val = rsiSeries[k];
      if (val !== undefined) {
        if (val < minR) minR = val;
        if (val > maxR) maxR = val;
        cnt++;
      }
    }
    if (cnt >= stochLen) {
      const span = maxR - minR;
      rawK[i] = span > 1e-6 ? ((rsiSeries[i]! - minR) / span) * 100 : 50;
    }
  }

  for (let i = 0; i < n; i++) {
    if (rawK[i] === undefined) continue;
    let sum = 0;
    let cnt = 0;
    for (let j = Math.max(0, i - kSmooth + 1); j <= i; j++) {
      if (rawK[j] !== undefined) {
        sum += rawK[j]!;
        cnt++;
      }
    }
    if (cnt >= kSmooth) kOut[i] = sum / cnt;
  }

  for (let i = 0; i < n; i++) {
    if (kOut[i] === undefined) continue;
    let sum = 0;
    let cnt = 0;
    for (let j = Math.max(0, i - dSmooth + 1); j <= i; j++) {
      if (kOut[j] !== undefined) {
        sum += kOut[j]!;
        cnt++;
      }
    }
    if (cnt >= dSmooth) dOut[i] = sum / cnt;
  }

  return { k: kOut, d: dOut };
}

/**
 * Rate of Change (%) and Momentum Acceleration (2nd derivative)
 */
export function calculateROC(
  closes: number[],
  length: number = 10
): { roc: (number | undefined)[]; accel: (number | undefined)[] } {
  const n = closes.length;
  const roc: (number | undefined)[] = new Array(n).fill(undefined);
  const accel: (number | undefined)[] = new Array(n).fill(undefined);

  for (let i = length; i < n; i++) {
    const prev = closes[i - length];
    if (prev > 0) {
      roc[i] = ((closes[i] - prev) / prev) * 100;
      if (i >= length + 3 && roc[i - 3] !== undefined) {
        accel[i] = roc[i]! - roc[i - 3]!;
      }
    }
  }
  return { roc, accel };
}

/**
 * Average True Range (ATR 14)
 */
export function calculateATR(candles: OHLCV[], length: number = 14): (number | undefined)[] {
  const n = candles.length;
  const result: (number | undefined)[] = new Array(n).fill(undefined);
  if (n === 0) return result;

  const tr: number[] = new Array(n);
  tr[0] = candles[0].high - candles[0].low;

  for (let i = 1; i < n; i++) {
    const cPrev = candles[i - 1].close;
    const h = candles[i].high;
    const l = candles[i].low;
    tr[i] = Math.max(h - l, Math.abs(h - cPrev), Math.abs(l - cPrev));
  }

  return calculateWilder(tr, length, 0);
}

/**
 * Supertrend (ATR 10, Multiplier 3.0)
 */
export function calculateSupertrend(
  candles: OHLCV[],
  atrLen: number = 10,
  mult: number = 3.0,
  precomputedAtr?: (number | undefined)[]
): { line: (number | undefined)[]; isBull: (boolean | undefined)[] } {
  const n = candles.length;
  const line: (number | undefined)[] = new Array(n).fill(undefined);
  const isBull: (boolean | undefined)[] = new Array(n).fill(undefined);
  if (n < 2) return { line, isBull };

  const atr = precomputedAtr ?? calculateATR(candles, atrLen);
  const finalUpper = new Array<number>(n).fill(0);
  const finalLower = new Array<number>(n).fill(0);
  const dir = new Array<boolean>(n).fill(true);

  for (let i = 0; i < n; i++) {
    const a = atr[i] ?? Math.max(candles[i].high - candles[i].low, candles[i].close * 0.01);
    const hl2 = (candles[i].high + candles[i].low) / 2;
    const basicUpper = hl2 + mult * a;
    const basicLower = hl2 - mult * a;

    if (i === 0) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      dir[i] = candles[i].close >= hl2;
    } else {
      const prevClose = candles[i - 1].close;
      finalUpper[i] =
        basicUpper < finalUpper[i - 1] || prevClose > finalUpper[i - 1] ? basicUpper : finalUpper[i - 1];
      finalLower[i] =
        basicLower > finalLower[i - 1] || prevClose < finalLower[i - 1] ? basicLower : finalLower[i - 1];

      if (dir[i - 1]) {
        dir[i] = candles[i].close >= finalLower[i];
      } else {
        dir[i] = candles[i].close > finalUpper[i];
      }
    }
    isBull[i] = dir[i];
    line[i] = dir[i] ? finalLower[i] : finalUpper[i];
  }

  return { line, isBull };
}

/**
 * ADX (14) + DI+ / DI- Trend Strength Indicator
 */
export function calculateADX(
  candles: OHLCV[],
  length: number = CFG.ADX_LEN
): {
  adx: (number | undefined)[];
  diPlus: (number | undefined)[];
  diMinus: (number | undefined)[];
} {
  const n = candles.length;
  const adx: (number | undefined)[] = new Array(n).fill(undefined);
  const diPlus: (number | undefined)[] = new Array(n).fill(undefined);
  const diMinus: (number | undefined)[] = new Array(n).fill(undefined);
  if (n < 3) return { adx, diPlus, diMinus };

  const tr: number[] = new Array(n).fill(0);
  const dmPlus: number[] = new Array(n).fill(0);
  const dmMinus: number[] = new Array(n).fill(0);
  tr[0] = candles[0].high - candles[0].low;

  for (let i = 1; i < n; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    tr[i] = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    dmPlus[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    dmMinus[i] = downMove > upMove && downMove > 0 ? downMove : 0;
  }

  const trSmooth = calculateWilder(tr, length, 1);
  const plusSmooth = calculateWilder(dmPlus, length, 1);
  const minusSmooth = calculateWilder(dmMinus, length, 1);
  const dx: number[] = new Array(n).fill(0);

  for (let i = 1; i < n; i++) {
    const t = trSmooth[i];
    const p = plusSmooth[i];
    const m = minusSmooth[i];
    if (t !== undefined && t > 0 && p !== undefined && m !== undefined) {
      const dp = (p / t) * 100;
      const dm = (m / t) * 100;
      diPlus[i] = dp;
      diMinus[i] = dm;
      const sum = dp + dm;
      dx[i] = sum > 0 ? (Math.abs(dp - dm) / sum) * 100 : 0;
    }
  }

  const adxSmooth = calculateWilder(dx, length, Math.min(length, n - 1));
  for (let i = 0; i < n; i++) {
    if (adxSmooth[i] !== undefined) {
      adx[i] = adxSmooth[i];
    }
  }

  return { adx, diPlus, diMinus };
}

/**
 * Bollinger Bands (20, 2.0), Z-Score & Volatility Squeeze Detection
 */
export function calculateBollinger(
  closes: number[],
  length: number = CFG.BB_LEN,
  mult: number = CFG.BB_MULT,
  squeezeOnlyLast: boolean = false
): {
  upper: (number | undefined)[];
  mid: (number | undefined)[];
  lower: (number | undefined)[];
  bandwidth: (number | undefined)[];
  zScore: (number | undefined)[];
  squeeze: boolean[];
} {
  const n = closes.length;
  const upper: (number | undefined)[] = new Array(n).fill(undefined);
  const mid: (number | undefined)[] = new Array(n).fill(undefined);
  const lower: (number | undefined)[] = new Array(n).fill(undefined);
  const bandwidth: (number | undefined)[] = new Array(n).fill(undefined);
  const zScore: (number | undefined)[] = new Array(n).fill(undefined);
  const squeeze: boolean[] = new Array(n).fill(false);

  const startBar = squeezeOnlyLast ? Math.max(length - 1, n - 60) : length - 1;
  if (n >= length) {
    for (let i = startBar; i < n; i++) {
      let winSum = 0;
      for (let k = i - length + 1; k <= i; k++) {
        winSum += closes[k];
      }
      const mean = winSum / length;
      let sqDiff = 0;
      for (let k = i - length + 1; k <= i; k++) {
        const d = closes[k] - mean;
        sqDiff += d * d;
      }
      const std = Math.sqrt(sqDiff / length);
      mid[i] = mean;
      upper[i] = mean + mult * std;
      lower[i] = mean - mult * std;
      bandwidth[i] = mean > 0 ? (upper[i]! - lower[i]!) / mean : 0;
      zScore[i] = std > 0 ? (closes[i] - mean) / std : 0;

      if (!squeezeOnlyLast || i === n - 1) {
        const startBw = Math.max(length - 1, i - 59);
        const bwLen = i - startBw + 1;
        if (bwLen >= 15) {
          // Exact algebraic equivalence to bandwidth[i] <= sorted[Math.floor(bwLen * 0.25)] with zero heap allocation
          const targetIdx = Math.floor(bwLen * 0.25);
          const curBw = bandwidth[i]!;
          let cntLess = 0;
          for (let k = startBw; k <= i; k++) {
            if (bandwidth[k]! < curBw) cntLess++;
          }
          squeeze[i] = cntLess <= targetIdx;
        }
      }
    }
  }

  return { upper, mid, lower, bandwidth, zScore, squeeze };
}

/**
 * Keltner Channels (EMA 20 ± 1.5 * ATR 10) for true TTM Squeeze detection
 */
export function calculateKeltner(
  candles: OHLCV[],
  ema20Series: (number | undefined)[],
  atr10Series: (number | undefined)[],
  mult: number = 1.5
): {
  upper: (number | undefined)[];
  mid: (number | undefined)[];
  lower: (number | undefined)[];
} {
  const n = candles.length;
  const upper: (number | undefined)[] = new Array(n).fill(undefined);
  const mid: (number | undefined)[] = new Array(n).fill(undefined);
  const lower: (number | undefined)[] = new Array(n).fill(undefined);

  for (let i = 0; i < n; i++) {
    const m = ema20Series[i];
    const a = atr10Series[i];
    if (m !== undefined && a !== undefined) {
      mid[i] = m;
      upper[i] = m + mult * a;
      lower[i] = m - mult * a;
    }
  }
  return { upper, mid, lower };
}

/**
 * Annualized Historical Volatility (Rolling log-return standard deviation)
 */
export function calculateHistoricalVolatility(
  closes: number[],
  length: number = 20,
  timeframe: Timeframe = '1d'
): (number | undefined)[] {
  const n = closes.length;
  const result: (number | undefined)[] = new Array(n).fill(undefined);
  if (n < length + 1) return result;

  const periodsPerYear =
    timeframe === '1d'
      ? 252
      : timeframe === '4h'
      ? 252 * 2
      : timeframe === '1h'
      ? 252 * 6.5
      : timeframe === '30m'
      ? 252 * 13
      : timeframe === '15m'
      ? 252 * 26
      : timeframe === '5m'
      ? 252 * 78
      : 252 * 390;

  const logRets = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    logRets[i] = closes[i] > 0 && closes[i - 1] > 0 ? Math.log(closes[i] / closes[i - 1]) : 0;
  }

  for (let i = length; i < n; i++) {
    let sum = 0;
    for (let k = i - length + 1; k <= i; k++) sum += logRets[k];
    const mean = sum / length;
    let sq = 0;
    for (let k = i - length + 1; k <= i; k++) {
      const d = logRets[k] - mean;
      sq += d * d;
    }
    const std = Math.sqrt(sq / Math.max(1, length - 1));
    result[i] = Number((std * Math.sqrt(periodsPerYear) * 100).toFixed(2));
  }

  return result;
}

function computeLastHistoricalVolatility(
  closes: number[],
  length: number = 20,
  timeframe: Timeframe = '1d'
): number | undefined {
  const n = closes.length;
  if (n < length + 1) return undefined;
  const periodsPerYear =
    timeframe === '1d'
      ? 252
      : timeframe === '4h'
      ? 252 * 2
      : timeframe === '1h'
      ? 252 * 6.5
      : timeframe === '30m'
      ? 252 * 13
      : timeframe === '15m'
      ? 252 * 26
      : timeframe === '5m'
      ? 252 * 78
      : 252 * 390;

  let sum = 0;
  const rets = new Float64Array(length);
  const start = n - length;
  for (let idx = 0, k = start; k < n; idx++, k++) {
    const lr = closes[k] > 0 && closes[k - 1] > 0 ? Math.log(closes[k] / closes[k - 1]) : 0;
    rets[idx] = lr;
    sum += lr;
  }
  const mean = sum / length;
  let sq = 0;
  for (let idx = 0; idx < length; idx++) {
    const d = rets[idx] - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / Math.max(1, length - 1));
  return Number((std * Math.sqrt(periodsPerYear) * 100).toFixed(2));
}

/**
 * On-Balance Volume (OBV) + 20-EMA Signal Line
 */
export function calculateOBV(candles: OHLCV[]): {
  obv: number[];
  obvEma: (number | undefined)[];
} {
  const n = candles.length;
  const obv: number[] = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    if (candles[i].close > candles[i - 1].close) {
      obv[i] = obv[i - 1] + candles[i].volume;
    } else if (candles[i].close < candles[i - 1].close) {
      obv[i] = obv[i - 1] - candles[i].volume;
    } else {
      obv[i] = obv[i - 1];
    }
  }
  const obvEma = calculateEMA(obv, 20);
  return { obv, obvEma };
}

/**
 * Institutional Rolling Volume-Weighted Average Price (O(N) sliding window).
 * Uses true volume when available, cleanly degrading to Typical-Price TWAP on zero-volume spot Forex feeds.
 */
export function calculateRollingVWAP(
  candles: OHLCV[],
  length: number = CFG.VWAP_LEN
): (number | undefined)[] {
  const n = candles.length;
  const result: (number | undefined)[] = new Array(n).fill(undefined);
  if (n === 0 || length <= 0) return result;

  let hasVol = false;
  for (let i = 0; i < n; i++) {
    if (candles[i].volume > 0) {
      hasVol = true;
      break;
    }
  }

  const pvArr = new Float64Array(n);
  const vArr = new Float64Array(n);
  let pvSum = 0;
  let vSum = 0;

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const typical = (c.high + c.low + c.close) / 3;
    const vol = hasVol ? Math.max(0, c.volume) : 1;
    const pv = typical * vol;
    pvArr[i] = pv;
    vArr[i] = vol;
    pvSum += pv;
    vSum += vol;

    if (i >= length) {
      pvSum -= pvArr[i - length];
      vSum -= vArr[i - length];
    }
    result[i] = vSum > 0 ? pvSum / vSum : c.close;
  }
  return result;
}

/**
 * Causal Buyer-Initiated VWAP, Seller-Initiated VWAP, and Rolling Buyer Volume Share (%).
 * Weights intrabar typical price by causal closing location pressure (CLV in [0.05, 0.95]).
 */
export function calculateBuyerSellerVWAP(
  candles: OHLCV[],
  length: number = CFG.VWAP_LEN
): {
  buyerVwap: (number | undefined)[];
  sellerVwap: (number | undefined)[];
  buyVolPct: (number | undefined)[];
} {
  const n = candles.length;
  const buyerVwap: (number | undefined)[] = new Array(n).fill(undefined);
  const sellerVwap: (number | undefined)[] = new Array(n).fill(undefined);
  const buyVolPct: (number | undefined)[] = new Array(n).fill(undefined);
  if (n === 0 || length <= 0) return { buyerVwap, sellerVwap, buyVolPct };

  let hasVol = false;
  for (let i = 0; i < n; i++) {
    if (candles[i].volume > 0) {
      hasVol = true;
      break;
    }
  }

  const buyPvArr = new Float64Array(n);
  const buyVArr = new Float64Array(n);
  const sellPvArr = new Float64Array(n);
  const sellVArr = new Float64Array(n);
  let buyPvSum = 0;
  let buyVSum = 0;
  let sellPvSum = 0;
  let sellVSum = 0;

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const typical = (c.high + c.low + c.close) / 3;
    const range = c.high - c.low;
    const prevClose = i > 0 ? candles[i - 1].close : c.open;
    const buyFrac =
      range > 1e-8
        ? Math.max(0.05, Math.min(0.95, (c.close - c.low) / range))
        : c.close >= prevClose
        ? 0.65
        : 0.35;
    const vol = hasVol ? Math.max(0, c.volume) : 1;
    const bv = vol * buyFrac;
    const sv = vol * (1 - buyFrac);

    buyPvArr[i] = typical * bv;
    buyVArr[i] = bv;
    sellPvArr[i] = typical * sv;
    sellVArr[i] = sv;

    buyPvSum += buyPvArr[i];
    buyVSum += buyVArr[i];
    sellPvSum += sellPvArr[i];
    sellVSum += sellVArr[i];

    if (i >= length) {
      buyPvSum -= buyPvArr[i - length];
      buyVSum -= buyVArr[i - length];
      sellPvSum -= sellPvArr[i - length];
      sellVSum -= sellVArr[i - length];
    }

    const totV = buyVSum + sellVSum;
    buyerVwap[i] = buyVSum > 0 ? buyPvSum / buyVSum : c.close;
    sellerVwap[i] = sellVSum > 0 ? sellPvSum / sellVSum : c.close;
    buyVolPct[i] = totV > 0 ? Number(((buyVSum / totV) * 100).toFixed(1)) : 50;
  }

  return { buyerVwap, sellerVwap, buyVolPct };
}

/**
 * Kaufman Efficiency Ratio (directional persistence vs random chop noise)
 */
export function calculateEfficiencyRatio(closes: number[], endIdx: number, length: number = 10): number {
  const startIdx = Math.max(0, endIdx - length);
  if (endIdx - startIdx < 4) return 0.5;
  const net = Math.abs(closes[endIdx] - closes[startIdx]);
  let path = 0;
  for (let k = startIdx + 1; k <= endIdx; k++) {
    path += Math.abs(closes[k] - closes[k - 1]);
  }
  return path > 0 ? net / path : 0.5;
}

function calculateEfficiencyRatioCandles(candles: OHLCV[], endIdx: number, length: number = 10): number {
  const startIdx = Math.max(0, endIdx - length);
  if (endIdx - startIdx < 4) return 0.5;
  const net = Math.abs(candles[endIdx].close - candles[startIdx].close);
  let path = 0;
  for (let k = startIdx + 1; k <= endIdx; k++) {
    path += Math.abs(candles[k].close - candles[k - 1].close);
  }
  return path > 0 ? net / path : 0.5;
}

/**
 * MACD Line, Signal Line, Histogram (12, 26, 9) — Warmup & Index Alignment Fixed.
 * Waits until EMA(26) finishes its SMA warmup window (i >= MACD_SLOW - 1) before feeding Signal EMA(9),
 * and maps signalLine strictly back to exact bar indices without shifting or warmup artifacts.
 */
export function calculateMACD(closes: number[]): {
  macdLine: (number | undefined)[];
  signalLine: (number | undefined)[];
  histLine: (number | undefined)[];
} {
  const n = closes.length;
  const emaFast = calculateEMA(closes, CFG.MACD_FAST);
  const emaSlow = calculateEMA(closes, CFG.MACD_SLOW);

  const macdLine: (number | undefined)[] = new Array(n).fill(undefined);
  const signalLine: (number | undefined)[] = new Array(n).fill(undefined);
  const histLine: (number | undefined)[] = new Array(n).fill(undefined);

  const validIndices: number[] = [];
  const macdValues: number[] = [];
  const warmupStart = Math.min(n - 1, CFG.MACD_SLOW - 1);

  for (let i = warmupStart; i < n; i++) {
    const f = emaFast[i];
    const s = emaSlow[i];
    if (f !== undefined && s !== undefined) {
      const val = f - s;
      macdLine[i] = val;
      validIndices.push(i);
      macdValues.push(val);
    }
  }

  const signalLineRaw = calculateEMA(macdValues, CFG.MACD_SIGNAL);
  for (let k = 0; k < validIndices.length; k++) {
    const idx = validIndices[k];
    const sig = signalLineRaw[k];
    const m = macdLine[idx];
    if (sig !== undefined && m !== undefined) {
      signalLine[idx] = sig;
      histLine[idx] = m - sig;
    }
  }

  return { macdLine, signalLine, histLine };
}

/**
 * Donchian Channels (O(N) monotonic deque)
 */
export function calculateDonchian(
  candles: OHLCV[],
  length: number = CFG.DONCHIAN_N
): {
  upper: (number | undefined)[];
  mid: (number | undefined)[];
  lower: (number | undefined)[];
} {
  const n = candles.length;
  const upper: (number | undefined)[] = new Array(n).fill(undefined);
  const lower: (number | undefined)[] = new Array(n).fill(undefined);
  const mid: (number | undefined)[] = new Array(n).fill(undefined);
  if (n === 0 || length <= 0) return { upper, mid, lower };

  const maxQ = new Int32Array(n);
  const minQ = new Int32Array(n);
  let maxHead = 0;
  let maxTail = 0;
  let minHead = 0;
  let minTail = 0;

  for (let i = 0; i < n; i++) {
    const expireBefore = i - length;
    while (maxHead < maxTail && maxQ[maxHead] <= expireBefore) maxHead++;
    while (minHead < minTail && minQ[minHead] <= expireBefore) minHead++;

    const hi = candles[i].high;
    const lo = candles[i].low;
    while (maxHead < maxTail && candles[maxQ[maxTail - 1]].high <= hi) maxTail--;
    while (minHead < minTail && candles[minQ[minTail - 1]].low >= lo) minTail--;

    maxQ[maxTail++] = i;
    minQ[minTail++] = i;

    if (i >= length - 1) {
      const u = candles[maxQ[maxHead]].high;
      const l = candles[minQ[minHead]].low;
      upper[i] = u;
      lower[i] = l;
      mid[i] = (u + l) / 2;
    }
  }

  return { upper, mid, lower };
}

/**
 * RSI Pivot Divergence Detector (Bullish / Bearish, strictly causal up to endIdx)
 */
export function detectRSIDivergence(
  candles: OHLCV[],
  rsiSeries: (number | undefined)[],
  endIdx: number = candles.length - 1,
  lookback: number = 35
): 'bullish' | 'bearish' | 'none' {
  const startIdx = Math.max(2, endIdx - lookback);
  if (endIdx - startIdx < 10) return 'none';

  const pivotLows: { idx: number; price: number; rsi: number }[] = [];
  const pivotHighs: { idx: number; price: number; rsi: number }[] = [];

  for (let i = startIdx + 2; i <= endIdx - 1; i++) {
    const r = rsiSeries[i];
    if (r === undefined) continue;

    if (
      candles[i].low <= candles[i - 1].low &&
      candles[i].low <= candles[i - 2].low &&
      candles[i].low <= candles[i + 1].low
    ) {
      pivotLows.push({ idx: i, price: candles[i].low, rsi: r });
    }

    if (
      candles[i].high >= candles[i - 1].high &&
      candles[i].high >= candles[i - 2].high &&
      candles[i].high >= candles[i + 1].high
    ) {
      pivotHighs.push({ idx: i, price: candles[i].high, rsi: r });
    }
  }

  if (pivotLows.length >= 2) {
    const p1 = pivotLows[pivotLows.length - 2];
    const p2 = pivotLows[pivotLows.length - 1];
    if (endIdx - p2.idx <= 8 && p2.idx - p1.idx >= 4) {
      if (p2.price < p1.price * 0.998 && p2.rsi > p1.rsi + 2.5 && p2.rsi < 48) {
        return 'bullish';
      }
    }
  }

  if (pivotHighs.length >= 2) {
    const p1 = pivotHighs[pivotHighs.length - 2];
    const p2 = pivotHighs[pivotHighs.length - 1];
    if (endIdx - p2.idx <= 8 && p2.idx - p1.idx >= 4) {
      if (p2.price > p1.price * 1.002 && p2.rsi < p1.rsi - 2.5 && p2.rsi > 52) {
        return 'bearish';
      }
    }
  }

  return 'none';
}

/**
 * Higher-Timeframe (HTF) Bias derived by true causal OHLCV resampling
 */
export function computeHigherTimeframeBias(candles: OHLCV[], factor: number = 5): HTFBias {
  if (candles.length < factor * 12) return 'NEUTRAL';

  const resampled = resampleCandlesOHLCV(candles, factor);
  if (resampled.length < 12) return 'NEUTRAL';

  const htfCloses = resampled.map((c) => c.close);
  const emaFast = calculateEMA(htfCloses, 10);
  const emaSlow = calculateEMA(htfCloses, 25);

  const last = htfCloses.length - 1;
  const c = htfCloses[last];
  const ef = emaFast[last] ?? c;
  const efPrev = emaFast[Math.max(0, last - 2)] ?? ef;
  const es = emaSlow[last] ?? ef;

  const slopeUp = ef > efPrev;
  const slopeDown = ef < efPrev;

  if (c > ef && (ef > es || slopeUp)) return 'BULLISH';
  if (c < ef && (ef < es || slopeDown)) return 'BEARISH';
  return 'NEUTRAL';
}

/**
 * Fibonacci Retracement Levels from swing high/low of lookback window (60 bars)
 */
export function calculateFibonacci(candles: OHLCV[], lookback: number = CFG.FIB_LOOKBACK): FibLevels | null {
  const start = Math.max(0, candles.length - lookback);
  const winLen = candles.length - start;
  if (winLen < 5) return null;

  let swingHigh = -Infinity;
  let swingLow = Infinity;
  let highPos = -1;
  let lowPos = -1;

  for (let i = 0; i < winLen; i++) {
    const c = candles[start + i];
    if (c.high > swingHigh) {
      swingHigh = c.high;
      highPos = i;
    }
    if (c.low < swingLow) {
      swingLow = c.low;
      lowPos = i;
    }
  }

  const diff = swingHigh - swingLow;
  if (!isFinite(diff) || diff <= 0) return null;

  const upswing = lowPos < highPos;
  const levels: Record<string, number> = {
    '0.0': swingHigh,
    '23.6': swingHigh - 0.236 * diff,
    '38.2': swingHigh - 0.382 * diff,
    '50.0': swingHigh - 0.5 * diff,
    '61.8': swingHigh - 0.618 * diff,
    '78.6': swingHigh - 0.786 * diff,
    '100.0': swingLow,
  };

  return { levels, high: swingHigh, low: swingLow, upswing };
}

/**
 * Volume Profile: POC, VAH, VAL (70% value area).
 * Explicitly flags `isTickEstimated` when asset has zero exchange volume (e.g., Forex).
 */
export function calculateVolumeProfile(
  candles: OHLCV[],
  lookback: number = CFG.VP_LOOKBACK,
  bins: number = CFG.VP_BINS
): VolumeProfileResult | null {
  const start = Math.max(0, candles.length - lookback);
  const winLen = candles.length - start;
  if (winLen < 5) return null;

  let hasRealVol = false;
  let priceMin = Infinity;
  let priceMax = -Infinity;
  for (let i = start; i < candles.length; i++) {
    const c = candles[i];
    if (c.volume > 0) hasRealVol = true;
    if (c.low < priceMin) priceMin = c.low;
    if (c.high > priceMax) priceMax = c.high;
  }

  if (!isFinite(priceMin) || !isFinite(priceMax) || priceMax <= priceMin) {
    return null;
  }

  const binEdges: number[] = new Array(bins + 1);
  const step = (priceMax - priceMin) / bins;
  for (let i = 0; i <= bins; i++) {
    binEdges[i] = priceMin + i * step;
  }
  const binVol = new Array(bins).fill(0);

  for (let i = start; i < candles.length; i++) {
    const row = candles[i];
    const lo = row.low;
    const hi = row.high;
    const vol = hasRealVol ? row.volume : 1.0;
    if (vol <= 0) continue;

    if (hi <= lo) {
      let idx = Math.floor((row.close - priceMin) / step);
      idx = Math.min(Math.max(idx, 0), bins - 1);
      binVol[idx] += vol;
      continue;
    }

    let loIdx = Math.floor((lo - priceMin) / step);
    let hiIdx = Math.floor((hi - priceMin) / step);
    loIdx = Math.min(Math.max(loIdx, 0), bins - 1);
    hiIdx = Math.min(Math.max(hiIdx, 0), bins - 1);
    const span = Math.max(hiIdx - loIdx + 1, 1);

    for (let b = loIdx; b <= hiIdx; b++) {
      binVol[b] += vol / span;
    }
  }

  let pocIdx = 0;
  let maxV = binVol[0];
  for (let b = 1; b < bins; b++) {
    if (binVol[b] > maxV) {
      maxV = binVol[b];
      pocIdx = b;
    }
  }

  const binCenters = binVol.map((_, i) => (binEdges[i] + binEdges[i + 1]) / 2);
  const poc = binCenters[pocIdx];

  const totalVol = binVol.reduce((a, b) => a + b, 0);
  const target = 0.7 * totalVol;
  let captured = binVol[pocIdx];
  let loB = pocIdx;
  let hiB = pocIdx;

  while (captured < target && (loB > 0 || hiB < bins - 1)) {
    const loVol = loB > 0 ? binVol[loB - 1] : -1;
    const hiVol = hiB < bins - 1 ? binVol[hiB + 1] : -1;
    if (hiVol >= loVol) {
      hiB += 1;
      captured += binVol[hiB];
    } else {
      loB -= 1;
      captured += binVol[loB];
    }
  }

  const val = binCenters[loB];
  const vah = binCenters[hiB];
  const profile = binCenters.map((p, i) => ({ price: p, volume: binVol[i] }));

  return {
    POC: poc,
    VAH: vah,
    VAL: val,
    isTickEstimated: !hasRealVol,
    bin_edges: binEdges,
    bin_vol: binVol,
    profile,
  };
}

export function detectCandlestickPatternAt(candles: OHLCV[], i: number): CandlestickPatterns {
  if (i <= 0 || i >= candles.length) {
    return {
      bullishEngulfing: false,
      bearishEngulfing: false,
      hammer: false,
      shootingStar: false,
      doji: false,
      invertedHammer: false,
      hangingMan: false,
      morningStar: false,
      eveningStar: false,
      bullishHarami: false,
      bearishHarami: false,
      piercingLine: false,
      darkCloudCover: false,
      threeWhiteSoldiers: false,
      threeBlackCrows: false,
      bullishMarubozu: false,
      bearishMarubozu: false,
      insideBar: false,
    };
  }

  const cur = candles[i];
  const prev = candles[i - 1];

  const body = Math.abs(cur.close - cur.open);
  const range = cur.high - cur.low;
  const upperWick = cur.high - Math.max(cur.close, cur.open);
  const lowerWick = Math.min(cur.close, cur.open) - cur.low;

  const prevBody = Math.abs(prev.close - prev.open);
  const prevRange = prev.high - prev.low;
  const prevMid = (prev.open + prev.close) / 2;

  const bullishEngulfing =
    prev.close < prev.open &&
    cur.close > cur.open &&
    cur.close >= prev.open &&
    cur.open <= prev.close;

  const bearishEngulfing =
    prev.close > prev.open &&
    cur.close < cur.open &&
    cur.open >= prev.close &&
    cur.close <= prev.open;

  const hammer =
    range > 0 &&
    body > 0 &&
    lowerWick >= 2 * body &&
    upperWick <= 0.3 * body &&
    body / range < 0.4;

  const shootingStar =
    range > 0 &&
    body > 0 &&
    upperWick >= 2 * body &&
    lowerWick <= 0.3 * body &&
    body / range < 0.4;

  const invertedHammer =
    range > 0 &&
    body > 0 &&
    prev.close < prev.open &&
    upperWick >= 2 * body &&
    lowerWick <= 0.35 * body &&
    body / range < 0.4;

  const hangingMan =
    range > 0 &&
    body > 0 &&
    prev.close > prev.open &&
    cur.high >= prev.high &&
    lowerWick >= 2 * body &&
    upperWick <= 0.35 * body &&
    body / range < 0.4;

  const doji = range > 0 && body / range < 0.1;

  const bullishHarami =
    prev.close < prev.open &&
    prevBody > 0 &&
    cur.close > cur.open &&
    body < prevBody * 0.6 &&
    cur.open >= prev.close &&
    cur.close <= prev.open;

  const bearishHarami =
    prev.close > prev.open &&
    prevBody > 0 &&
    cur.close < cur.open &&
    body < prevBody * 0.6 &&
    cur.open <= prev.close &&
    cur.close >= prev.open;

  const piercingLine =
    prev.close < prev.open &&
    prevRange > 0 &&
    prevBody / prevRange >= 0.45 &&
    cur.close > cur.open &&
    cur.open < prev.close &&
    cur.close > prevMid &&
    cur.close < prev.open;

  const darkCloudCover =
    prev.close > prev.open &&
    prevRange > 0 &&
    prevBody / prevRange >= 0.45 &&
    cur.close < cur.open &&
    cur.open > prev.close &&
    cur.close < prevMid &&
    cur.close > prev.open;

  const bullishMarubozu =
    range > 0 &&
    cur.close > cur.open &&
    body / range >= 0.85;

  const bearishMarubozu =
    range > 0 &&
    cur.close < cur.open &&
    body / range >= 0.85;

  const insideBar = cur.high <= prev.high && cur.low >= prev.low;

  let morningStar = false;
  let eveningStar = false;
  let threeWhiteSoldiers = false;
  let threeBlackCrows = false;

  if (i >= 2) {
    const b2 = candles[i - 2];
    const b2Body = Math.abs(b2.close - b2.open);
    const b2Range = b2.high - b2.low;
    const b2Mid = (b2.open + b2.close) / 2;

    morningStar =
      b2.close < b2.open &&
      b2Range > 0 &&
      b2Body / b2Range >= 0.45 &&
      prevBody <= b2Body * 0.35 &&
      Math.max(prev.open, prev.close) <= b2.close + b2Body * 0.25 &&
      cur.close > cur.open &&
      cur.close > b2Mid;

    eveningStar =
      b2.close > b2.open &&
      b2Range > 0 &&
      b2Body / b2Range >= 0.45 &&
      prevBody <= b2Body * 0.35 &&
      Math.min(prev.open, prev.close) >= b2.close - b2Body * 0.25 &&
      cur.close < cur.open &&
      cur.close < b2Mid;

    threeWhiteSoldiers =
      b2.close > b2.open &&
      prev.close > prev.open &&
      cur.close > cur.open &&
      prev.close > b2.close &&
      cur.close > prev.close &&
      range > 0 &&
      upperWick <= range * 0.3 &&
      prev.open >= b2.open &&
      cur.open >= prev.open;

    threeBlackCrows =
      b2.close < b2.open &&
      prev.close < prev.open &&
      cur.close < cur.open &&
      prev.close < b2.close &&
      cur.close < prev.close &&
      range > 0 &&
      lowerWick <= range * 0.3 &&
      prev.open <= b2.open &&
      cur.open <= prev.open;
  }

  return {
    bullishEngulfing,
    bearishEngulfing,
    hammer,
    shootingStar,
    doji,
    invertedHammer,
    hangingMan,
    morningStar,
    eveningStar,
    bullishHarami,
    bearishHarami,
    piercingLine,
    darkCloudCover,
    threeWhiteSoldiers,
    threeBlackCrows,
    bullishMarubozu,
    bearishMarubozu,
    insideBar,
  };
}

export function detectCandlestickPatterns(candles: OHLCV[]): CandlestickPatterns[] {
  const n = candles.length;
  const result: CandlestickPatterns[] = new Array(n);
  for (let i = 0; i < n; i++) {
    result[i] = detectCandlestickPatternAt(candles, i);
  }
  return result;
}

export function estimateTodaysHigh(
  candles: OHLCV[],
  lastPrice: number,
  lastAtr: number,
  emaFast: number | undefined,
  emaSlow: number | undefined,
  macdVal: number | undefined,
  macdSig: number | undefined,
  adxVal?: number
): number {
  const recentStart = Math.max(0, candles.length - 14);
  const upMoves: number[] = [];
  for (let i = recentStart; i < candles.length; i++) {
    const bar = candles[i];
    upMoves.push(Math.max(0, bar.high - bar.open));
  }
  upMoves.sort((a, b) => a - b);
  const medianUp = upMoves.length > 0 ? upMoves[Math.floor(upMoves.length * 0.5)] : 0;
  const baseMove = Math.max(medianUp, 0.45 * lastAtr);

  let mult = 1.0;
  if (emaFast !== undefined && emaSlow !== undefined && macdVal !== undefined && macdSig !== undefined) {
    if (emaFast > emaSlow && macdVal > macdSig) {
      mult = adxVal !== undefined && adxVal >= 25 ? 1.2 : 1.1;
    } else if (emaFast < emaSlow && macdVal < macdSig) {
      mult = 0.65;
    }
  }

  return lastPrice + baseMove * mult;
}

interface BarScoreSnapshot {
  score: number;
  rawScore: number;
  confidence: number;
  grade: ConvictionGrade;
  regime: MarketRegime;
  signal: SignalType;
  reasons: string[];
  warnings: string[];
  framework: FrameworkBreakdown;
  reversalDetails?: ReversalSignalDetails;
  pocZoneState?: PocZoneState;
  pocTarget?: number | null;
}

function classifyConvictionGrade(confidence: number, absScore: number): ConvictionGrade {
  if (confidence >= 80 && absScore >= 3) return 'A+';
  if (confidence >= 70 && absScore >= 2) return 'A';
  if (confidence >= 58) return 'B';
  if (confidence >= 45) return 'C';
  return 'D';
}

export function classifySetupType(
  row: IndicatorRow,
  inFib: boolean,
  inVa: boolean,
  bbSqueeze: boolean,
  divergence: 'bullish' | 'bearish' | 'none',
  structure?: MarketStructureAnalysis
): SetupType {
  const hasConfirmedChartBreakout = Boolean(
    structure?.chartPatterns?.some((cp) => cp.status === 'BREAKOUT_CONFIRMED')
  );
  if (
    row.brkUp ||
    row.brkDn ||
    bbSqueeze ||
    row.ttmSqueeze ||
    structure?.bos !== 'NONE' ||
    hasConfirmedChartBreakout
  ) {
    return 'BREAKOUT';
  }
  if (
    structure?.choch !== 'NONE' ||
    structure?.liquiditySweep !== 'NONE' ||
    divergence !== 'none' ||
    row.patterns.bullishEngulfing ||
    row.patterns.bearishEngulfing ||
    row.patterns.hammer ||
    row.patterns.shootingStar ||
    row.patterns.morningStar ||
    row.patterns.eveningStar ||
    row.patterns.piercingLine ||
    row.patterns.darkCloudCover
  ) {
    return 'REVERSAL';
  }
  if (inFib || inVa || structure?.inDemandZone || structure?.inSupplyZone) return 'PULLBACK';
  return 'TREND';
}

/**
 * Core non-redundant signal reason & regime builder (de-correlated from overlapping EMA stacking).
 */
export function computeBarSignalAt(
  i: number,
  rows: IndicatorRow[],
  candles: OHLCV[],
  htfBias: HTFBias,
  inFib: boolean,
  inVa: boolean,
  vpPoc: number | undefined,
  bbSqueeze: boolean,
  divergence: 'bullish' | 'bearish' | 'none',
  tradeStyle: TradeStyle = 'swing',
  efficiencyRatio: number = 0.5,
  structure?: MarketStructureAnalysis,
  regimeAnalysis?: RegimeAnalysis,
  mtfAnalysis?: MTFAnalysis,
  hasRealVolume: boolean = true,
  vp?: VolumeProfileResult | null,
  fib?: FibLevels | null,
  alphaContext?: {
    relativeStrength?: RelativeStrengthSnapshot;
    marketContext?: MarketContext;
    market?: MarketType;
    enable52wAndMomentum12_1?: boolean;
  }
): BarScoreSnapshot {
  const row = rows[i];
  const prevRow = i > 0 ? rows[i - 1] : row;
  const price = row.close;
  const atr = row.atr ?? Math.max(row.high - row.low, price * 0.01);
  const rsi = row.rsi ?? 50;
  const prevRsi = prevRow.rsi ?? rsi;
  const adx = row.adx ?? 20;
  const diPlus = row.diPlus ?? 20;
  const diMinus = row.diMinus ?? 20;
  const relVol = row.relVol ?? 1.0;
  const isDaytrade = tradeStyle === 'daytrade';

  const regime: MarketRegime =
    regimeAnalysis?.coarseRegime ??
    (adx >= 24 ? 'STRONG TREND' : adx >= 17 ? 'DEVELOPING TREND' : 'CHOPPY / RANGE');

  const reasons: string[] = [];
  const warnings: string[] = [];

  // Build normalized non-overlapping factor contributions scaled to [-7, +7]
  let netEdge = 0;
  let alignedPillars = 0;
  let opposingPillars = 0;

  // 1. Unified Trend Structure: VWAP + Supertrend + EMA(1/9/19/21/50/200) + Donchian
  let trendSignal = 0;
  const ema1Above9 = row.ema9 !== undefined && price > row.ema9;
  const ema1Below9 = row.ema9 !== undefined && price < row.ema9;
  const ema9Above19 =
    row.ema9 !== undefined &&
    (row.ema19 !== undefined ? row.ema9 > row.ema19 : row.emaFast !== undefined && row.ema9 > row.emaFast);
  const ema9Below19 =
    row.ema9 !== undefined &&
    (row.ema19 !== undefined ? row.ema9 < row.ema19 : row.emaFast !== undefined && row.ema9 < row.emaFast);
  const vwapBull = row.vwap !== undefined && row.vwap > 0 && price > row.vwap;
  const vwapBear = row.vwap !== undefined && row.vwap > 0 && price < row.vwap;
  const trendTrioBull = vwapBull && row.supertrendBull === true && ema1Above9;
  const trendTrioBear = vwapBear && row.supertrendBull === false && ema1Below9;

  if (row.emaFast !== undefined && row.emaSlow !== undefined) {
    const emaMid = row.emaMid ?? row.emaSlow;
    const fullBull = (row.ema9 ?? row.emaFast) > row.emaFast && row.emaFast > emaMid && emaMid > row.emaSlow && price > row.emaSlow;
    const fullBear = (row.ema9 ?? row.emaFast) < row.emaFast && row.emaFast < emaMid && emaMid < row.emaSlow && price < row.emaSlow;

    if (fullBull) {
      trendSignal += 1.4;
      reasons.push('[TREND] Unified EMA(1/9/19/21/50/200) bullish trend stack active');
    } else if (fullBear) {
      trendSignal -= 1.4;
      reasons.push('[TREND] Unified EMA(1/9/19/21/50/200) bearish distribution stack active');
    } else if (row.emaFast > row.emaSlow && price > row.emaSlow) {
      trendSignal += 0.9;
      reasons.push('[TREND] Bullish EMA21 > EMA200 macro posture');
    } else if (row.emaFast < row.emaSlow && price < row.emaSlow) {
      trendSignal -= 0.9;
      reasons.push('[TREND] Bearish EMA21 < EMA200 macro posture');
    } else if (price > row.emaSlow) {
      trendSignal += 0.35;
    } else {
      trendSignal -= 0.35;
    }

    if (ema1Above9 && ema9Above19) {
      trendSignal += 0.3;
      reasons.push('[TREND·EMA 1/9] Price (EMA1) > EMA9 > EMA19 bullish momentum');
    } else if (ema1Below9 && ema9Below19) {
      trendSignal -= 0.3;
      reasons.push('[TREND·EMA 1/9] Price (EMA1) < EMA9 < EMA19 bearish momentum');
    }

    if (row.supertrendBull !== undefined) {
      trendSignal += row.supertrendBull ? 0.45 : -0.45;
      reasons.push(
        row.supertrendBull
          ? `[SUPERTREND] Bullish trailing support at ${formatPrice(row.supertrend)}`
          : `[SUPERTREND] Bearish trailing resistance at ${formatPrice(row.supertrend)}`
      );
    }

    if (row.vwap !== undefined && row.vwap > 0) {
      const vw = isDaytrade ? 0.55 : 0.4;
      if (price > row.vwap) {
        trendSignal += vw;
        reasons.push(`[VWAP] Price above VWAP (${formatPrice(row.vwap)}) — bullish upward trend`);
      } else {
        trendSignal -= vw;
        reasons.push(`[VWAP] Price below VWAP (${formatPrice(row.vwap)}) — bearish downward trend`);
      }
    }

    if (trendTrioBull) {
      trendSignal += 0.2;
      reasons.push('[TREND TRIO] VWAP + Supertrend + EMA 1/9 aligned bullish');
    } else if (trendTrioBear) {
      trendSignal -= 0.2;
      reasons.push('[TREND TRIO] VWAP + Supertrend + EMA 1/9 aligned bearish');
    }
  }

  // Framework Pillar 1: Trend -> VWAP + Supertrend + EMA (1/9/21) + Donchian Channels
  const emaFastVal = row.emaFast;
  const prevEmaFastVal = prevRow.emaFast ?? emaFastVal;
  const emaFastRising = emaFastVal !== undefined && prevEmaFastVal !== undefined ? emaFastVal >= prevEmaFastVal * 0.999 : true;
  const emaFastFalling = emaFastVal !== undefined && prevEmaFastVal !== undefined ? emaFastVal <= prevEmaFastVal * 1.001 : true;
  const donSpan =
    row.donU !== undefined && row.donL !== undefined
      ? Math.max(row.donU - row.donL, atr * 0.5, 1e-6)
      : 0;
  const donPos = donSpan > 0 && row.donL !== undefined ? (price - row.donL) / donSpan : 0.5;
  const donBullTrend =
    emaFastVal !== undefined &&
    row.donM !== undefined &&
    price > emaFastVal &&
    price > row.donM &&
    (emaFastVal >= row.donM * 0.992 || donPos >= 0.65 || Boolean(row.brkUp)) &&
    emaFastRising;
  const donBearTrend =
    emaFastVal !== undefined &&
    row.donM !== undefined &&
    price < emaFastVal &&
    price < row.donM &&
    (emaFastVal <= row.donM * 1.008 || donPos <= 0.35 || Boolean(row.brkDn)) &&
    emaFastFalling;

  let fwTrendDelta = 0;
  if (donBullTrend || trendTrioBull) {
    fwTrendDelta = donBullTrend && trendTrioBull ? 0.7 : donPos >= 0.65 ? 0.65 : 0.45;
    trendSignal += fwTrendDelta;
    reasons.push(
      `[FRAMEWORK·TREND] ${trendTrioBull ? 'VWAP + Supertrend + EMA 1/9' : 'EMA21 + Donchian'} bullish trend (${Math.round(donPos * 100)}% pos)`
    );
  } else if (donBearTrend || trendTrioBear) {
    fwTrendDelta = donBearTrend && trendTrioBear ? -0.7 : donPos <= 0.35 ? -0.65 : -0.45;
    trendSignal += fwTrendDelta;
    reasons.push(
      `[FRAMEWORK·TREND] ${trendTrioBear ? 'VWAP + Supertrend + EMA 1/9' : 'EMA21 + Donchian'} bearish trend (${Math.round(donPos * 100)}% pos)`
    );
  } else if (row.donM !== undefined) {
    fwTrendDelta = price > row.donM ? 0.15 : -0.15;
    trendSignal += fwTrendDelta;
  }

  netEdge += Math.max(-1.85, Math.min(1.85, trendSignal));

  // 2. ADX Strength, DI Dominance & Market Structure (BOS / ChoCH / HH-HL / Liquidity Sweeps)
  let structSignal = 0;
  const diSpread = diPlus - diMinus;
  if (adx >= 20) {
    if (diPlus > diMinus) {
      structSignal += diSpread >= 10 ? 1.1 : 0.85;
      reasons.push(`[REGIME] ${regimeAnalysis?.detailedRegime || regime} (ADX ${adx.toFixed(1)}, DI+ > DI-)`);
    } else {
      structSignal -= diSpread <= -10 ? 1.1 : 0.85;
      reasons.push(`[REGIME] ${regimeAnalysis?.detailedRegime || regime} (ADX ${adx.toFixed(1)}, DI- > DI+)`);
    }
  } else if (diSpread >= 10) {
    structSignal += 0.45;
  } else if (diSpread <= -10) {
    structSignal -= 0.45;
  }
  if (adx < 14) {
    warnings.push(`Low ADX (${adx.toFixed(1)}) choppy regime — trend reliability degraded`);
  }

  if (structure) {
    if (structure.bos === 'BULLISH') {
      structSignal += 0.7;
      reasons.push('[STRUCTURE] Bullish Break of Structure (BOS) above prior swing high');
    } else if (structure.bos === 'BEARISH') {
      structSignal -= 0.7;
      reasons.push('[STRUCTURE] Bearish Break of Structure (BOS) below prior swing low');
    }
    if (structure.choch === 'BULLISH') {
      structSignal += 0.75;
      reasons.push('[STRUCTURE] Bullish Change of Character (ChoCH) reversal break');
    } else if (structure.choch === 'BEARISH') {
      structSignal -= 0.75;
      reasons.push('[STRUCTURE] Bearish Change of Character (ChoCH) reversal break');
    }
    if (structure.liquiditySweep === 'BULLISH_SWEEP') {
      structSignal += 0.6;
      reasons.push('[LIQUIDITY] Bullish sell-side liquidity sweep & reclaim');
    } else if (structure.liquiditySweep === 'BEARISH_SWEEP') {
      structSignal -= 0.6;
      reasons.push('[LIQUIDITY] Bearish buy-side liquidity sweep rejection');
    }
    if (structure.falseBreakout === 'FAILED_BULL_BREAKOUT') {
      structSignal -= 0.8;
      warnings.push('False bullish breakout detected (rejected back into prior 20-bar range)');
    } else if (structure.falseBreakout === 'FAILED_BEAR_BREAKDOWN') {
      structSignal += 0.8;
      warnings.push('False bearish breakdown detected (reclaimed prior 20-bar support)');
    }

    if (structure.buySideLiquidityZones && structure.buySideLiquidityZones.length > 0 && atr > 0) {
      const topLiq = structure.buySideLiquidityZones[0];
      if ((topLiq.mid - price) / atr <= 1.5) {
        reasons.push(`[LIQUIDITY] Overhead buy-side liquidity pool at ${formatPrice(topLiq.mid)} (${topLiq.touches} touches)`);
      }
    }
    if (structure.sellSideLiquidityZones && structure.sellSideLiquidityZones.length > 0 && atr > 0) {
      const botLiq = structure.sellSideLiquidityZones[0];
      if ((price - botLiq.mid) / atr <= 1.5) {
        reasons.push(`[LIQUIDITY] Resting sell-side liquidity pool at ${formatPrice(botLiq.mid)} (${botLiq.touches} touches)`);
      }
    }

    if (structure.chartPatterns && structure.chartPatterns.length > 0) {
      for (const cp of structure.chartPatterns.slice(0, 2)) {
        const neckStr = cp.neckline ? ` @ ${formatPrice(cp.neckline)}` : '';
        if (cp.status === 'BREAKOUT_CONFIRMED') {
          if (cp.bias === 'BULLISH') {
            structSignal += 0.75;
            reasons.push(`[CHART PATTERN] ${cp.name} volume-confirmed bullish breakout${neckStr}`);
          } else if (cp.bias === 'BEARISH') {
            structSignal -= 0.75;
            reasons.push(`[CHART PATTERN] ${cp.name} volume-confirmed bearish breakdown${neckStr}`);
          }
        } else if (cp.status === 'UNCONFIRMED_LOW_VOL') {
          if (cp.bias === 'BULLISH') structSignal -= 0.25;
          else if (cp.bias === 'BEARISH') structSignal += 0.25;
          warnings.push(`${cp.name} breakout lacks volume confirmation (${relVol.toFixed(2)}x avg) — fakeout risk`);
        } else {
          if (cp.bias === 'BULLISH') structSignal += 0.25;
          else if (cp.bias === 'BEARISH') structSignal -= 0.25;
          reasons.push(`[CHART PATTERN] ${cp.name} forming (${cp.bias.toLowerCase()} bias${neckStr})`);
        }
      }
    }
  }

  const barRange = Math.max(row.high - row.low, 1e-8);
  const closePos = (row.close - row.low) / barRange;

  if (row.brkUp) {
    const volOk = !hasRealVolume || relVol >= 1.15;
    const convOk = closePos >= 0.52;
    if (volOk && convOk) {
      structSignal += 0.7;
      reasons.push(
        hasRealVolume
          ? `[BREAKOUT] Volume-confirmed breakout above ${CFG.BREAKOUT_N}-bar high (${relVol.toFixed(2)}x vol)`
          : `[BREAKOUT] Range breakout above ${CFG.BREAKOUT_N}-bar high`
      );
    } else if (!hasRealVolume || relVol < 1.0 || !convOk) {
      if (hasRealVolume && relVol < 0.9) structSignal -= 0.25;
      warnings.push(
        hasRealVolume && relVol < 1.0
          ? `Low-volume 20-bar breakout (${relVol.toFixed(2)}x avg vol) — fakeout risk`
          : `Weak-close 20-bar breakout (upper-wick rejection) — fakeout risk`
      );
    }
  }
  if (row.brkDn) {
    const volOk = !hasRealVolume || relVol >= 1.15;
    const convOk = closePos <= 0.48;
    if (volOk && convOk) {
      structSignal -= 0.7;
      reasons.push(
        hasRealVolume
          ? `[BREAKOUT] Heavy breakdown below ${CFG.BREAKOUT_N}-bar low (${relVol.toFixed(2)}x vol)`
          : `[BREAKOUT] Range breakdown below ${CFG.BREAKOUT_N}-bar low`
      );
    } else if (!hasRealVolume || relVol < 1.0 || !convOk) {
      if (hasRealVolume && relVol < 0.9) structSignal += 0.25;
      warnings.push(
        hasRealVolume && relVol < 1.0
          ? `Low-volume 20-bar breakdown (${relVol.toFixed(2)}x avg vol) — fakeout risk`
          : `Weak-close 20-bar breakdown (lower-wick reclaim) — fakeout risk`
      );
    }
  }
  netEdge += Math.max(-2.0, Math.min(2.0, structSignal));

  // 3. Momentum Pillar (MACD + RSI + StochRSI + ROC Acceleration + Divergence)
  let momSignal = 0;
  if (row.macd !== undefined && row.macdSig !== undefined) {
    const hist = row.macdHist ?? row.macd - row.macdSig;
    const prevHist = prevRow.macdHist ?? hist;
    if (row.macd > row.macdSig && hist >= prevHist) {
      momSignal += 0.7;
      reasons.push('[MOMENTUM] MACD bullish with accelerating histogram');
    } else if (row.macd < row.macdSig && hist <= prevHist) {
      momSignal -= 0.7;
      reasons.push('[MOMENTUM] MACD bearish with expanding downward momentum');
    } else if (row.macd > row.macdSig) {
      momSignal += 0.25;
    } else {
      momSignal -= 0.25;
    }
  }

  if (row.stochRsiK !== undefined && row.stochRsiD !== undefined) {
    if (row.stochRsiK > row.stochRsiD && row.stochRsiK < 78) {
      momSignal += 0.25;
    } else if (row.stochRsiK < row.stochRsiD && row.stochRsiK > 22) {
      momSignal -= 0.25;
    }
  }
  if (row.momAccel !== undefined) {
    if (row.momAccel > 0.5 && (row.roc10 ?? 0) > 0) momSignal += 0.2;
    else if (row.momAccel < -0.5 && (row.roc10 ?? 0) < 0) momSignal -= 0.2;
  }

  if (divergence === 'bullish') {
    momSignal += 0.85;
    reasons.push('[DIVERGENCE] Bullish RSI swing divergence (hidden accumulation)');
  } else if (divergence === 'bearish') {
    momSignal -= 0.85;
    warnings.push('Bearish RSI divergence — price high unconfirmed by momentum');
  }

  const p = row.patterns;
  const bullCandleTags: string[] = [];
  const bearCandleTags: string[] = [];
  if (p.bullishEngulfing) bullCandleTags.push('Bullish Engulfing');
  if (p.hammer) bullCandleTags.push('Hammer');
  if (p.invertedHammer) bullCandleTags.push('Inverted Hammer');
  if (p.morningStar) bullCandleTags.push('Morning Star');
  if (p.threeWhiteSoldiers) bullCandleTags.push('Three White Soldiers');
  if (p.piercingLine) bullCandleTags.push('Piercing Line');
  if (p.bullishHarami) bullCandleTags.push('Bullish Harami');
  if (p.bullishMarubozu) bullCandleTags.push('Bullish Marubozu');

  if (p.bearishEngulfing) bearCandleTags.push('Bearish Engulfing');
  if (p.shootingStar) bearCandleTags.push('Shooting Star');
  if (p.hangingMan) bearCandleTags.push('Hanging Man');
  if (p.eveningStar) bearCandleTags.push('Evening Star');
  if (p.threeBlackCrows) bearCandleTags.push('Three Black Crows');
  if (p.darkCloudCover) bearCandleTags.push('Dark Cloud Cover');
  if (p.bearishHarami) bearCandleTags.push('Bearish Harami');
  if (p.bearishMarubozu) bearCandleTags.push('Bearish Marubozu');

  if (bullCandleTags.length > 0) {
    momSignal += Math.min(0.65, bullCandleTags.length * 0.35);
    reasons.push(`[PATTERN] Bullish candle trigger: ${bullCandleTags.join(', ')}`);
  }
  if (bearCandleTags.length > 0) {
    momSignal -= Math.min(0.65, bearCandleTags.length * 0.35);
    reasons.push(`[PATTERN] Bearish candle trigger: ${bearCandleTags.join(', ')}`);
  }
  if (p.insideBar) {
    reasons.push('[PATTERN] Inside Bar compression coil forming');
  }

  // Mirror of the strong-uptrend overbought relaxation (74 -> 78): in a strong downtrend RSI
  // routinely sits below 32, so a bounce there is a counter-trend scalp, not a reversal.
  const bearTrendStack = row.emaFast !== undefined && row.emaSlow !== undefined && row.emaFast < row.emaSlow;
  const strongBearTrend = bearTrendStack && adx >= 22 && diMinus > diPlus;
  const oversoldLimit = strongBearTrend ? 28 : 32;

  if (rsi < oversoldLimit) {
    if (rsi > prevRsi || bullCandleTags.length > 0 || divergence === 'bullish') {
      momSignal += 0.55;
      reasons.push(`[RSI] Oversold bounce (${rsi.toFixed(1)}) with reversal trigger`);
    } else {
      warnings.push(`RSI oversold (${rsi.toFixed(1)}) without bounce confirmation — falling knife risk`);
    }
  } else if (
    rsi > (row.emaFast !== undefined && row.emaSlow !== undefined && row.emaFast > row.emaSlow && adx >= 20 ? 80 : 76)
  ) {
    momSignal -= 0.55;
    warnings.push(`RSI overbought (${rsi.toFixed(1)}) — exhaustion pullback risk`);
  } else if (
    row.emaFast !== undefined &&
    row.emaMid !== undefined &&
    row.emaFast >= row.emaMid &&
    price > row.emaFast &&
    rsi >= 60 &&
    rsi <= 76
  ) {
    momSignal += 0.55;
    reasons.push(`[RSI] Strong bullish trend momentum (${rsi.toFixed(1)}) holding above EMA21`);
  } else if (row.emaFast !== undefined && row.emaSlow !== undefined && row.emaFast > row.emaSlow && rsi >= 50 && rsi < 60 && rsi > prevRsi) {
    momSignal += 0.2;
    reasons.push(`[RSI] Healthy uptrend pullback turning up (${rsi.toFixed(1)})`);
  } else if (bearTrendStack && rsi >= 37 && rsi <= 56 && (rsi < prevRsi || price < row.emaFast!)) {
    momSignal -= 0.45;
    reasons.push(`[RSI] Bearish trend momentum capped (${rsi.toFixed(1)})`);
  }
  netEdge += Math.max(-1.6, Math.min(1.6, momSignal));

  // 4. Smart-Money Volume Flow (strictly skipped on zero-volume Forex feeds)
  let volSignal = 0;
  if (hasRealVolume && row.obv !== undefined && row.obvEma !== undefined) {
    const prevObv = prevRow.obv ?? row.obv;
    if (row.obv > row.obvEma && row.obv >= prevObv) {
      volSignal += 0.65;
      reasons.push('[VOLUME] OBV rising above 20-EMA (institutional accumulation)');
    } else if (row.obv < row.obvEma && row.obv <= prevObv) {
      volSignal -= 0.65;
      reasons.push('[VOLUME] OBV falling below 20-EMA (distribution pressure)');
    }
    if (row.volSpike) {
      if (row.close > row.open) {
        volSignal += 0.35;
        reasons.push(`[VOLUME] Bullish volume surge (${relVol.toFixed(2)}x avg vol)`);
      } else if (row.close < row.open) {
        volSignal -= 0.35;
        reasons.push(`[VOLUME] Heavy sell volume spike (${relVol.toFixed(2)}x avg vol)`);
      }
    }
  }
  netEdge += Math.max(-1.0, Math.min(1.0, volSignal));

  // 5. Framework Entry -> Fibonacci Retracement + Volume Profile (POC/VAH/VAL) & Zones
  if (inFib) reasons.push('[ENTRY] Price inside 38.2%-61.8% Fibonacci golden pocket');
  if (inVa && hasRealVolume) reasons.push('[ENTRY] Price inside 70% Volume Profile Value Area');
  if (vpPoc && hasRealVolume && Math.abs(price - vpPoc) / price < 0.006) {
    reasons.push('[ENTRY] Testing high-volume Point of Control (POC)');
  }
  if (structure?.inDemandZone) {
    netEdge += 0.45;
    reasons.push('[ZONE] Price testing unmitigated bullish Demand order-block');
  }
  if (structure?.inSupplyZone) {
    netEdge -= 0.45;
    reasons.push('[ZONE] Price testing unmitigated bearish Supply zone');
  }
  if (bbSqueeze || row.ttmSqueeze) {
    reasons.push('[VOLATILITY] TTM Bollinger-Keltner squeeze active (breakout compression)');
  }

  const vpValid = Boolean(vp && !vp.isTickEstimated && hasRealVolume);
  const nearVal = Boolean(vpValid && vp && Math.abs(price - vp.VAL) <= 0.85 * atr);
  const nearVah = Boolean(vpValid && vp && Math.abs(price - vp.VAH) <= 0.85 * atr);
  const effectivePoc = vpValid && vp ? vp.POC : vpPoc;
  const nearPoc = Boolean(hasRealVolume && effectivePoc && Math.abs(price - effectivePoc) <= 0.7 * atr);
  const inFibRetrace =
    inFib ||
    Boolean(
      fib &&
        price >= Math.min(fib.levels['23.6'], fib.levels['61.8']) &&
        price <= Math.max(fib.levels['23.6'], fib.levels['61.8'])
    );
  const bullHoldCandle =
    row.close >= row.open || p.bullishEngulfing || p.hammer || closePos >= 0.54;
  const bearRejectCandle =
    row.close <= row.open || p.bearishEngulfing || p.shootingStar || closePos <= 0.46;

  let fwEntryDelta = 0;
  let fwEntryBull = false;
  let fwEntryBear = false;
  const fibVaBullOk =
    trendSignal > -0.1 || Boolean(structure?.inDemandZone) || divergence === 'bullish' || rsi <= 36;
  const fibVaBearOk =
    trendSignal < 0.1 || Boolean(structure?.inSupplyZone) || divergence === 'bearish' || rsi >= 66;
  if (inFib && inVa) {
    if (bullHoldCandle && fibVaBullOk) {
      fwEntryDelta = nearVal || nearPoc ? 0.7 : 0.55;
      fwEntryBull = true;
      netEdge += fwEntryDelta;
      reasons.push('[FRAMEWORK·ENTRY] Fib golden retracement + Volume Profile Value Area support');
    } else if (bearRejectCandle && fibVaBearOk) {
      fwEntryDelta = nearVah || nearPoc ? -0.65 : -0.45;
      fwEntryBear = true;
      netEdge += fwEntryDelta;
      reasons.push('[FRAMEWORK·ENTRY] Fib golden retracement + Volume Profile Value Area rejection');
    }
  } else if (
    (inFibRetrace || nearVal || (nearPoc && (!effectivePoc || row.close >= effectivePoc * 0.996))) &&
    bullHoldCandle &&
    (trendSignal > 0 || structure?.inDemandZone)
  ) {
    fwEntryDelta = (inFibRetrace && (nearVal || nearPoc)) ? 0.5 : 0.3;
    fwEntryBull = true;
    netEdge += fwEntryDelta;
    reasons.push(
      `[FRAMEWORK·ENTRY] Bullish entry near ${inFibRetrace ? 'Fib retracement' : ''}${
        inFibRetrace && (nearVal || nearPoc) ? ' + ' : ''
      }${nearVal ? 'VP VAL' : nearPoc ? 'VP POC' : ''}`
    );
  } else if (
    (inFibRetrace || nearVah || (nearPoc && (!effectivePoc || row.close <= effectivePoc * 1.004))) &&
    bearRejectCandle &&
    (trendSignal < 0 || structure?.inSupplyZone)
  ) {
    fwEntryDelta = (inFibRetrace && (nearVah || nearPoc)) ? -0.5 : -0.3;
    fwEntryBear = true;
    netEdge += fwEntryDelta;
    reasons.push(
      `[FRAMEWORK·ENTRY] Bearish rejection near ${inFibRetrace ? 'Fib retracement' : ''}${
        inFibRetrace && (nearVah || nearPoc) ? ' + ' : ''
      }${nearVah ? 'VP VAH' : nearPoc ? 'VP POC' : ''}`
    );
  }

  // Framework Pillar 4: Comprehensive Trend Reversal Engine
  // Includes: RSI, EMA 200 Cross, MACD, Breakout + Chart/Candlestick Patterns,
  // Buyer/Seller VWAP, Low Volume Trend Exhaustion, Low Momentum Exhaustion, and Volume Profile POC + RSI
  const prevMacdVal = prevRow.macd;
  const prevMacdSigVal = prevRow.macdSig;
  const curHistVal =
    row.macd !== undefined && row.macdSig !== undefined
      ? row.macdHist ?? row.macd - row.macdSig
      : undefined;
  const prevHistVal =
    prevRow.macd !== undefined && prevRow.macdSig !== undefined
      ? prevRow.macdHist ?? prevRow.macd - prevRow.macdSig
      : curHistVal;
  const macdBullRev = Boolean(
    row.macd !== undefined &&
      row.macdSig !== undefined &&
      ((prevMacdVal !== undefined &&
        prevMacdSigVal !== undefined &&
        row.macd > row.macdSig &&
        prevMacdVal <= prevMacdSigVal) ||
        (curHistVal !== undefined &&
          prevHistVal !== undefined &&
          curHistVal > prevHistVal &&
          curHistVal > -0.25 * atr &&
          (row.macd > row.macdSig || prevHistVal < 0)))
  );
  const macdBearRev = Boolean(
    row.macd !== undefined &&
      row.macdSig !== undefined &&
      ((prevMacdVal !== undefined &&
        prevMacdSigVal !== undefined &&
        row.macd < row.macdSig &&
        prevMacdVal >= prevMacdSigVal) ||
        (curHistVal !== undefined &&
          prevHistVal !== undefined &&
          curHistVal < prevHistVal &&
          curHistVal < 0.25 * atr &&
          (row.macd < row.macdSig || prevHistVal > 0)))
  );
  const volBullRev = hasRealVolume
    ? ((relVol >= 1.15 || row.volSpike) && row.close > row.open) ||
      Boolean(row.obv !== undefined && row.obvEma !== undefined && row.obv > row.obvEma && row.obv > (prevRow.obv ?? row.obv))
    : closePos >= 0.65 && row.close > row.open;
  const volBearRev = hasRealVolume
    ? ((relVol >= 1.15 || row.volSpike) && row.close < row.open) ||
      Boolean(row.obv !== undefined && row.obvEma !== undefined && row.obv < row.obvEma && row.obv < (prevRow.obv ?? row.obv))
    : closePos <= 0.35 && row.close < row.open;
  const hasBullChartBreakout = Boolean(
    structure?.chartPatterns?.some((cp) => cp.status === 'BREAKOUT_CONFIRMED' && cp.bias === 'BULLISH')
  );
  const hasBearChartBreakout = Boolean(
    structure?.chartPatterns?.some((cp) => cp.status === 'BREAKOUT_CONFIRMED' && cp.bias === 'BEARISH')
  );
  const brkBullRev = Boolean(
    row.brkUp ||
      structure?.bos === 'BULLISH' ||
      structure?.choch === 'BULLISH' ||
      hasBullChartBreakout ||
      (row.donM !== undefined && price > row.donM && prevRow.close <= (prevRow.donM ?? prevRow.close))
  );
  const brkBearRev = Boolean(
    row.brkDn ||
      structure?.bos === 'BEARISH' ||
      structure?.choch === 'BEARISH' ||
      hasBearChartBreakout ||
      (row.donM !== undefined && price < row.donM && prevRow.close >= (prevRow.donM ?? prevRow.close))
  );
  const candleBullRev = bullCandleTags.length > 0 || (closePos >= 0.72 && row.close > row.open && prevRow.close < prevRow.open);
  const candleBearRev = bearCandleTags.length > 0 || (closePos <= 0.28 && row.close < row.open && prevRow.close > prevRow.open);

  // 4a. EMA 200 Crossover Trend Reversal
  const ema200CrossBull = Boolean(
    row.emaSlow !== undefined &&
      prevRow.emaSlow !== undefined &&
      prevRow.close <= prevRow.emaSlow &&
      price > row.emaSlow
  );
  const ema200CrossBear = Boolean(
    row.emaSlow !== undefined &&
      prevRow.emaSlow !== undefined &&
      prevRow.close >= prevRow.emaSlow &&
      price < row.emaSlow
  );
  const ema200Cross: 'BULLISH' | 'BEARISH' | 'NONE' = ema200CrossBull
    ? 'BULLISH'
    : ema200CrossBear
    ? 'BEARISH'
    : 'NONE';

  // 4b. Buyer / Seller VWAP Reversal & Orderflow Control
  const buyVolPct = row.buyVolPct ?? 50;
  const bsVwapBullRev = Boolean(
    row.sellerVwap !== undefined &&
      ((price > row.sellerVwap && prevRow.close <= (prevRow.sellerVwap ?? prevRow.close)) ||
        (row.buyerVwap !== undefined && price > row.buyerVwap && buyVolPct >= 56 && price > prevRow.close))
  );
  const bsVwapBearRev = Boolean(
    row.buyerVwap !== undefined &&
      ((price < row.buyerVwap && prevRow.close >= (prevRow.buyerVwap ?? prevRow.close)) ||
        (row.sellerVwap !== undefined && price < row.sellerVwap && buyVolPct <= 44 && price < prevRow.close))
  );
  const buyerSellerVwapBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = bsVwapBullRev
    ? 'BULLISH'
    : bsVwapBearRev
    ? 'BEARISH'
    : row.buyerVwap !== undefined && row.sellerVwap !== undefined
    ? price > row.sellerVwap && buyVolPct >= 52
      ? 'BULLISH'
      : price < row.buyerVwap && buyVolPct <= 48
      ? 'BEARISH'
      : 'NEUTRAL'
    : 'NEUTRAL';

  // 4c. RSI Reversal Trigger
  const rsiBullRev = (rsi <= 35 && (rsi > prevRsi || divergence === 'bullish' || candleBullRev)) || divergence === 'bullish';
  const rsiBearRev = (rsi >= 68 && (rsi < prevRsi || divergence === 'bearish' || candleBearRev)) || divergence === 'bearish';

  // 4d. Low Volume Exhaustion during an active trend
  const activeUptrendForExh =
    (row.emaFast !== undefined && price > row.emaFast && (row.roc10 ?? 0) > 1.2) ||
    (row.supertrendBull === true && (row.roc10 ?? 0) > 1.5);
  const activeDowntrendForExh =
    (row.emaFast !== undefined && price < row.emaFast && (row.roc10 ?? 0) < -1.2) ||
    (row.supertrendBull === false && (row.roc10 ?? 0) < -1.5);
  const lowVolumeBearishExhaustion = Boolean(hasRealVolume && activeUptrendForExh && relVol < 0.78 && adx >= 17);
  const lowVolumeBullishExhaustion = Boolean(hasRealVolume && activeDowntrendForExh && relVol < 0.78 && adx >= 17);
  const volumeExhaustion: 'BULLISH_REVERSAL' | 'BEARISH_REVERSAL' | 'NONE' = lowVolumeBearishExhaustion
    ? 'BEARISH_REVERSAL'
    : lowVolumeBullishExhaustion
    ? 'BULLISH_REVERSAL'
    : 'NONE';

  // 4e. Low Momentum Exhaustion during an active trend
  const momFadeBearish = Boolean(
    activeUptrendForExh &&
      (((row.momAccel ?? 0) < -0.55 && rsi < prevRsi) ||
        (curHistVal !== undefined && prevHistVal !== undefined && curHistVal > 0 && curHistVal < prevHistVal * 0.8 && rsi < prevRsi))
  );
  const momFadeBullish = Boolean(
    activeDowntrendForExh &&
      (((row.momAccel ?? 0) > 0.55 && rsi > prevRsi) ||
        (curHistVal !== undefined && prevHistVal !== undefined && curHistVal < 0 && curHistVal > prevHistVal * 0.8 && rsi > prevRsi))
  );
  const momentumExhaustion: 'BULLISH_REVERSAL' | 'BEARISH_REVERSAL' | 'NONE' = momFadeBearish
    ? 'BEARISH_REVERSAL'
    : momFadeBullish
    ? 'BULLISH_REVERSAL'
    : 'NONE';

  // 4f. Volume Profile POC + RSI Rule
  let pocZoneState: PocZoneState | undefined;
  let pocTarget: number | null = null;
  let pocBullRev = false;
  let pocBearRev = false;
  let blockPrematureBullByPoc = false;
  let blockPrematureBearByPoc = false;

  if (effectivePoc !== undefined && effectivePoc > 0 && atr > 0) {
    const pocBand = Math.max(0.45 * atr, effectivePoc * 0.004);
    pocTarget = effectivePoc;
    const lookAnchor = candles[Math.max(0, i - 4)].close;
    const strongBullHold = Boolean(
      row.emaFast !== undefined &&
        row.emaSlow !== undefined &&
        row.emaFast > row.emaSlow &&
        price > row.emaFast &&
        adx >= 25 &&
        diPlus > diMinus &&
        vwapBull &&
        row.supertrendBull === true
    );
    const strongBearHold = Boolean(
      row.emaFast !== undefined &&
        row.emaSlow !== undefined &&
        row.emaFast < row.emaSlow &&
        price < row.emaFast &&
        adx >= 25 &&
        diMinus > diPlus &&
        vwapBear &&
        row.supertrendBull === false
    );
    const hasBullRevConfirm = Boolean(
      bsVwapBullRev || brkBullRev || ema200CrossBull || divergence === 'bullish' || (candleBullRev && rsi > prevRsi)
    );
    const hasBearRevConfirm = Boolean(
      bsVwapBearRev || brkBearRev || ema200CrossBear || divergence === 'bearish' || (candleBearRev && rsi < prevRsi)
    );

    if (Math.abs(price - effectivePoc) <= pocBand) {
      pocZoneState = 'AT_POC_REVERSAL';
      const cameFromAbove = lookAnchor > effectivePoc + pocBand * 0.4 || rsi <= 46;
      const cameFromBelow = lookAnchor < effectivePoc - pocBand * 0.4 || rsi >= 54;
      if (cameFromAbove && !cameFromBelow) {
        pocBullRev = true;
        netEdge += 0.55;
        reasons.push(`[VP POC + RSI] Price at POC zone (${formatPrice(effectivePoc)}) — bullish reversal bounce`);
      } else if (cameFromBelow && !cameFromAbove) {
        pocBearRev = true;
        netEdge -= 0.55;
        reasons.push(`[VP POC + RSI] Price at POC zone (${formatPrice(effectivePoc)}) — bearish reversal rejection`);
      } else {
        reasons.push(`[VP POC + RSI] Price inside POC reaction zone (${formatPrice(effectivePoc)}) — reversal watch`);
      }
    } else if (price < effectivePoc - pocBand) {
      if (rsi <= 35) {
        pocZoneState = 'BELOW_POC_OVERSOLD';
        if (!strongBearHold || hasBullRevConfirm) {
          pocBullRev = true;
          netEdge += 0.75;
          reasons.push(
            `[VP POC + RSI] Below POC & RSI oversold (${rsi.toFixed(1)}) — bullish reversal targeting POC (${formatPrice(effectivePoc)})`
          );
        } else {
          reasons.push(
            `[VP POC + RSI] Below POC & RSI oversold (${rsi.toFixed(1)}) — awaiting reversal trigger toward POC (${formatPrice(effectivePoc)})`
          );
        }
      } else {
        pocZoneState = 'WAIT_FOR_RSI_EXTREME';
        const bullTrendActive = Boolean(
          row.emaFast !== undefined &&
            row.emaMid !== undefined &&
            price > row.emaFast &&
            row.emaFast > row.emaMid &&
            diPlus > diMinus
        );
        if (!bullTrendActive && !trendTrioBear && (netEdge > -0.6 || candleBullRev || rsiBullRev || macdBullRev)) {
          blockPrematureBullByPoc = true;
          warnings.push(
            `Price below POC (${formatPrice(effectivePoc)}) & RSI not oversold (${rsi.toFixed(1)}) — wait for oversold RSI before reversal`
          );
        }
      }
    } else {
      // price > effectivePoc + pocBand
      if (rsi >= 68) {
        pocZoneState = 'ABOVE_POC_OVERBOUGHT';
        if ((!strongBullHold && hasBearRevConfirm) || (hasBearRevConfirm && rsi < prevRsi)) {
          pocBearRev = true;
          netEdge -= 0.7;
          reasons.push(
            `[VP POC + RSI] Above POC & RSI overbought (${rsi.toFixed(1)}) — bearish reversal targeting POC (${formatPrice(effectivePoc)})`
          );
        } else {
          reasons.push(
            `[VP POC + RSI] Above POC & RSI overbought (${rsi.toFixed(1)}) — watching for bearish trigger toward POC (${formatPrice(effectivePoc)})`
          );
        }
      } else {
        pocZoneState = 'WAIT_FOR_RSI_EXTREME';
        if (!trendTrioBear && (netEdge < 0.6 || candleBearRev || macdBearRev)) {
          blockPrematureBearByPoc = true;
          warnings.push(
            `Price above POC (${formatPrice(effectivePoc)}) & RSI not overbought (${rsi.toFixed(1)}) — wait for overbought RSI before reversal`
          );
        }
      }
    }
  }

  if (ema200CrossBull) {
    netEdge += 0.75;
    reasons.push(`[REVERSAL·EMA200] Price crossed ABOVE EMA200 (${formatPrice(row.emaSlow)}) — bullish trend reversal`);
  } else if (ema200CrossBear) {
    netEdge -= 0.75;
    reasons.push(`[REVERSAL·EMA200] Price crossed BELOW EMA200 (${formatPrice(row.emaSlow)}) — bearish trend reversal`);
  }

  if (bsVwapBullRev) {
    netEdge += 0.35;
    reasons.push(
      `[REVERSAL·B/S VWAP] Reclaimed Seller VWAP (${formatPrice(row.sellerVwap)}) · ${Math.round(buyVolPct)}% buyer pressure`
    );
  } else if (bsVwapBearRev) {
    netEdge -= 0.35;
    reasons.push(
      `[REVERSAL·B/S VWAP] Broke below Buyer VWAP (${formatPrice(row.buyerVwap)}) · ${Math.round(100 - buyVolPct)}% seller pressure`
    );
  }

  if (lowVolumeBearishExhaustion) {
    netEdge -= 0.45;
    warnings.push(`Low volume (${relVol.toFixed(2)}x avg) during active uptrend — bearish reversal exhaustion risk`);
    reasons.push(`[REVERSAL·VOLUME] Uptrend volume fading (${relVol.toFixed(2)}x avg) — reversal risk`);
  } else if (lowVolumeBullishExhaustion) {
    netEdge += 0.45;
    reasons.push(`[REVERSAL·VOLUME] Downtrend volume drying up (${relVol.toFixed(2)}x avg) — bullish reversal risk`);
  }

  if (momFadeBearish) {
    netEdge -= 0.4;
    warnings.push(`Low/fading momentum during uptrend — bearish reversal warning`);
    reasons.push('[REVERSAL·MOMENTUM] Bullish momentum fading — reversal warning');
  } else if (momFadeBullish) {
    netEdge += 0.4;
    reasons.push('[REVERSAL·MOMENTUM] Bearish momentum fading — bullish reversal warning');
  }

  const bullRevList: string[] = [];
  if (rsiBullRev) bullRevList.push('RSI');
  if (ema200CrossBull) bullRevList.push('EMA200 Cross');
  if (macdBullRev) bullRevList.push('MACD');
  if (brkBullRev) bullRevList.push('Breakout');
  if (candleBullRev) bullRevList.push('Candlestick');
  if (bsVwapBullRev) bullRevList.push('Buyer/Seller VWAP');
  if (lowVolumeBullishExhaustion) bullRevList.push('Low-Vol Exhaustion');
  if (momFadeBullish) bullRevList.push('Momentum Exhaustion');
  if (pocBullRev) bullRevList.push('VP POC+RSI');

  const bearRevList: string[] = [];
  if (rsiBearRev) bearRevList.push('RSI');
  if (ema200CrossBear) bearRevList.push('EMA200 Cross');
  if (macdBearRev) bearRevList.push('MACD');
  if (brkBearRev) bearRevList.push('Breakout');
  if (candleBearRev) bearRevList.push('Candlestick');
  if (bsVwapBearRev) bearRevList.push('Buyer/Seller VWAP');
  if (lowVolumeBearishExhaustion) bearRevList.push('Low-Vol Exhaustion');
  if (momFadeBearish) bearRevList.push('Momentum Exhaustion');
  if (pocBearRev) bearRevList.push('VP POC+RSI');

  const bullRevHits = bullRevList.length;
  const bearRevHits = bearRevList.length;
  let fwRevDelta = 0;
  if (bullRevHits >= 3 && bullRevHits > bearRevHits) {
    fwRevDelta = bullRevHits >= 4 ? 0.95 : 0.65;
    netEdge += fwRevDelta;
    reasons.push(`[FRAMEWORK·REVERSAL] Bullish Trend Reversal (${bullRevList.join(' + ')})`);
  } else if (bearRevHits >= 3 && bearRevHits > bullRevHits) {
    fwRevDelta = bearRevHits >= 4 ? -0.95 : -0.65;
    netEdge += fwRevDelta;
    reasons.push(`[FRAMEWORK·REVERSAL] Bearish Trend Reversal (${bearRevList.join(' + ')})`);
  } else if (bullRevHits === 2 && (macdBullRev || ema200CrossBull || pocBullRev) && netEdge > 0) {
    fwRevDelta = 0.25;
    netEdge += fwRevDelta;
  } else if (bearRevHits === 2 && (macdBearRev || ema200CrossBear || pocBearRev) && netEdge < 0) {
    fwRevDelta = -0.25;
    netEdge += fwRevDelta;
  }

  const pocBullOverride = pocZoneState === 'BELOW_POC_OVERSOLD' || (pocZoneState === 'AT_POC_REVERSAL' && pocBullRev);
  const pocBearOverride = pocZoneState === 'ABOVE_POC_OVERBOUGHT' || (pocZoneState === 'AT_POC_REVERSAL' && pocBearRev);

  // 6. Framework Pillar 3: Support/Resistance -> EMA200 + RSI + Volatility Control
  const reversalOverride = Boolean(
    mtfAnalysis?.validatedReversalAllowed ||
      ema200CrossBull ||
      ema200CrossBear ||
      (pocBullOverride && bullRevHits >= 2) ||
      (pocBearOverride && bearRevHits >= 2)
  );
  const distEma21Atr = row.emaFast !== undefined && atr > 0 ? (price - row.emaFast) / atr : 0;
  const distEma200Atr = row.emaSlow !== undefined && atr > 0 ? (price - row.emaSlow) / atr : 0;
  const volRating = regimeAnalysis?.volatilityRating ?? 5;

  // Short-term EMA21 control & extreme parabolic blowoff check
  if (row.emaFast !== undefined && atr > 0) {
    if (distEma21Atr >= 0 && distEma21Atr <= (isDaytrade ? 1.4 : 3.0) && netEdge > 0.3) {
      netEdge += 0.35;
    } else if (!isDaytrade && distEma21Atr < -0.25 && netEdge > 0.25 && !reversalOverride) {
      const shallowAboveEma200 = distEma21Atr >= -0.9 && (row.emaSlow === undefined || price > row.emaSlow);
      netEdge -= shallowAboveEma200 ? 0.45 : 0.8;
    } else if (distEma21Atr > 0.15 && netEdge < -0.25 && !reversalOverride) {
      netEdge += isDaytrade && (price > (row.emaSlow ?? price) || distEma21Atr <= 1.2) ? 0.25 : 0.7;
    }

    const bullBlowoffLim = isDaytrade ? 3.5 : 3.8;
    const validHighVolBrk = Boolean(row.brkUp && (!hasRealVolume || relVol >= 1.35) && rsi < 78);
    if (
      ((distEma21Atr > bullBlowoffLim && rsi >= 73) || ((row.bbZ ?? 0) > 2.8 && rsi >= 76)) &&
      !validHighVolBrk
    ) {
      netEdge -= 0.85;
      warnings.push(`Overextended +${distEma21Atr.toFixed(1)} ATR above EMA21 — chasing risk`);
    } else if ((distEma21Atr < -bullBlowoffLim && rsi <= 25) || ((row.bbZ ?? 0) < -2.8 && rsi <= 24)) {
      netEdge += 0.8;
      warnings.push(`Stretched ${distEma21Atr.toFixed(1)} ATR below EMA21 — snapback bounce risk`);
    }
  }

  // Macro EMA200 + RSI Support/Resistance dynamics (biggest empirical win-rate separator)
  let fwSrDelta = 0;
  let fwSrBull = false;
  let fwSrBear = false;
  const distEma200Pct =
    row.emaSlow !== undefined && row.emaSlow > 0 ? ((price - row.emaSlow) / row.emaSlow) * 100 : 0;
  if (row.emaSlow !== undefined && atr > 0) {
    if (netEdge > 0.35) {
      if (distEma200Atr >= -0.5 && distEma200Atr <= 3.1 && rsi >= 54 && rsi <= 75) {
        fwSrDelta = distEma200Atr <= 2.4 && rsi >= 60 ? 0.75 : 0.45;
        fwSrBull = true;
        netEdge += fwSrDelta;
        reasons.push(`[FRAMEWORK·S/R] EMA200 support held (+${distEma200Atr.toFixed(1)} ATR) & RSI ${rsi.toFixed(1)} healthy`);
      } else if (Math.abs(distEma200Atr) <= 0.9 && rsi < 44 && rsi > prevRsi) {
        fwSrDelta = 0.5;
        fwSrBull = true;
        netEdge += fwSrDelta;
        reasons.push(`[FRAMEWORK·S/R] Reclaiming EMA200 support from RSI ${rsi.toFixed(1)} bounce`);
      } else if (distEma200Atr > 4.2 && (distEma21Atr > 2.4 || distEma200Pct > 32 || rsi >= 76)) {
        const isSmoothLowVolTrend = !isDaytrade && volRating <= 5 && distEma21Atr <= 2.25;
        fwSrDelta = isSmoothLowVolTrend ? -0.45 : -1.15;
        netEdge += fwSrDelta;
        if (!isSmoothLowVolTrend) {
          warnings.push(`Extended far above EMA200 (+${distEma200Atr.toFixed(1)} ATR) — mean-reversion risk`);
        }
      } else if (distEma200Atr > 3.6 && distEma21Atr > 2.2 && rsi >= 74) {
        fwSrDelta = row.brkUp && rsi <= 76 ? -0.35 : -0.75;
        netEdge += fwSrDelta;
        warnings.push(`Extended far above EMA200 (+${distEma200Atr.toFixed(1)} ATR) — mean-reversion risk`);
      }
      if (isDaytrade && alphaContext?.market === 'stocks') {
        const roc10Val = row.roc10 ?? 0;
        if (
          !reversalOverride &&
          !structure?.inDemandZone &&
          (rsi >= 72 ||
            distEma21Atr > 2.25 ||
            roc10Val >= 5.0 ||
            (distEma200Atr > 3.2 && rsi >= 66))
        ) {
          netEdge -= 1.05;
          warnings.push(`Stretched intraday run (+${distEma21Atr.toFixed(1)} ATR EMA21, RSI ${rsi.toFixed(1)}, ROC ${roc10Val.toFixed(1)}%) — pullback risk`);
        } else if (
          distEma21Atr >= -1.25 &&
          distEma21Atr <= 0.45 &&
          rsi >= 36 &&
          rsi <= 56 &&
          (row.close < row.open || price <= (row.vwap ?? price)) &&
          (row.emaSlow === undefined || price > row.emaSlow || bullRevHits >= 2)
        ) {
          netEdge += 1.1;
          reasons.push(`[INTRADAY·PULLBACK] Controlled dip toward intraday VWAP/EMA21 (RSI ${rsi.toFixed(1)})`);
        }
      }
      if (!isDaytrade && alphaContext?.market === 'stocks') {
        const strongVolBrk = hasRealVolume ? relVol >= 1.25 : true;
        if (
          row.brkUp &&
          ((distEma21Atr > 2.35 && (!strongVolBrk || rsi >= 74)) ||
            (distEma200Atr > 3.6 && distEma21Atr > 1.8 && !strongVolBrk))
        ) {
          netEdge -= 0.85;
        }
        if ((row.roc10 ?? 0) >= 12.5 && distEma21Atr > 2.2 && (!strongVolBrk || rsi >= 75)) {
          netEdge -= 0.75;
        }
      }
      if (!isDaytrade && rsi < 48 && !row.brkUp && !reversalOverride && !structure?.inDemandZone && bullRevHits < 2) {
        netEdge -= rsi < 41 ? 0.85 : 0.45;
      }
      if (
        !isDaytrade &&
        alphaContext?.market === 'stocks' &&
        row.emaSlow !== undefined &&
        price < row.emaSlow &&
        !reversalOverride &&
        !structure?.inDemandZone &&
        bullRevHits < 2 &&
        rsi < 48
      ) {
        netEdge -= 0.45;
      }
      if (hasRealVolume) {
        if (buyVolPct >= 56 && row.close > row.open) netEdge += 0.25;
        else if (buyVolPct <= 42 && !row.brkUp) netEdge -= 0.35;
      }
    } else if (netEdge < -0.35) {
      if (price < row.emaSlow && rsi > 52 && rsi > prevRsi) {
        fwSrDelta = 0.95;
        netEdge += fwSrDelta;
        warnings.push(`Upside momentum bounce below EMA200 (RSI ${rsi.toFixed(1)} rising) — short squeeze risk`);
      } else if (distEma200Atr >= -2.75 && distEma200Atr <= 0.4 && rsi >= 37 && rsi <= 56) {
        fwSrDelta = distEma200Atr >= -2.2 ? -0.7 : -0.45;
        fwSrBear = true;
        netEdge += fwSrDelta;
        reasons.push(`[FRAMEWORK·S/R] EMA200 resistance rejection (${distEma200Atr.toFixed(1)} ATR) & RSI ${rsi.toFixed(1)} capped`);
      } else if (Math.abs(distEma200Atr) <= 0.9 && rsi > 65 && rsi < prevRsi) {
        fwSrDelta = -0.45;
        fwSrBear = true;
        netEdge += fwSrDelta;
        reasons.push(`[FRAMEWORK·S/R] Rejecting EMA200 resistance from RSI ${rsi.toFixed(1)} rollover`);
      } else if (distEma200Atr < -3.4 && (distEma21Atr < -2.1 || distEma200Pct < -24 || rsi <= 34)) {
        const isSmoothDowntrend = !isDaytrade && volRating <= 5 && distEma21Atr >= -2.1 && rsi >= 38;
        fwSrDelta = isSmoothDowntrend ? 0.5 : 1.3;
        netEdge += fwSrDelta;
        if (!isSmoothDowntrend) {
          warnings.push(`Stretched far below EMA200 (${distEma200Atr.toFixed(1)} ATR) — snapback bounce risk`);
        }
      } else if (distEma200Atr < -2.8 && (distEma21Atr < -1.8 || rsi <= 35)) {
        fwSrDelta = 0.85;
        netEdge += fwSrDelta;
        warnings.push(`Stretched far below EMA200 (${distEma200Atr.toFixed(1)} ATR) — snapback bounce risk`);
      }
      if (
        !isDaytrade &&
        rsi < 38 &&
        !(row.brkDn && (!hasRealVolume || relVol >= 1.35) && adx >= 26 && rsi >= 32)
      ) {
        netEdge += rsi < 33 && bearRevHits < 2 ? 1.25 : 0.65;
        warnings.push(`Oversold swing short zone (RSI ${rsi.toFixed(1)}, ROC ${(row.roc10 ?? 0).toFixed(1)}%) — snapback squeeze risk`);
      }
      if (!isDaytrade && row.brkDn && distEma200Atr < -0.6 && (rsi < 38 || (!hasRealVolume && relVol < 1.1))) {
        netEdge += 0.45;
      }
      if (
        isDaytrade &&
        alphaContext?.market === 'stocks' &&
        ((rsi < 39 && !((bearRevHits >= 3 || (bearRevHits >= 2 && macdBearRev)) && relVol >= 1.35)) ||
          (row.brkDn && distEma21Atr < -1.2))
      ) {
        netEdge += rsi < 35 ? 1.45 : 1.05;
        warnings.push(`Stretched intraday downside flush (RSI ${rsi.toFixed(1)}) — mean-reversion bounce risk`);
      }
      if (hasRealVolume) {
        if (buyVolPct <= 44 && row.close < row.open) netEdge -= 0.25;
        else if (buyVolPct >= 58 && !row.brkDn) netEdge += 0.35;
      }
    }
  }

  // Controlled Volatility Bonus + mild tail trim only at extreme volatility
  if (hasRealVolume) {
    if (netEdge > 0.3) {
      if (volRating <= 4) {
        netEdge += 0.55;
        reasons.push(`[QUALITY] Controlled volatility trend posture (Vol ${volRating}/10)`);
      } else if (volRating === 5) {
        netEdge += 0.25;
        reasons.push(`[QUALITY] Controlled volatility trend posture (Vol ${volRating}/10)`);
      } else if (!isDaytrade && volRating >= 9) {
        netEdge -= 0.45;
      } else if (!isDaytrade && volRating >= 7) {
        netEdge -= 0.2;
      }
    } else if (netEdge < -0.35) {
      if (!isDaytrade && volRating >= 8) {
        netEdge += 0.5; // Shorting high-volatility names can squeeze
      }
    }
  }

  // 20-bar Directional Persistence (smoothness of accumulation / distribution)
  if (i >= 20) {
    let upCount = 0;
    for (let k = i - 19; k <= i; k++) {
      if (candles[k].close > candles[k - 1].close) upCount++;
    }
    if (upCount >= 12 && netEdge > 0.4 && distEma200Atr <= 3.3) {
      netEdge += 0.3;
    } else if (upCount <= 7 && netEdge < -0.4 && distEma200Atr >= -3.1) {
      netEdge -= 0.3;
    }
  }

  // 7. Regime Noise Dampening & Directional Efficiency Reward
  if (adx < 14) {
    netEdge *= bbSqueeze || row.brkUp || row.brkDn ? 0.85 : 0.72;
  }
  if (efficiencyRatio < 0.22 && !bbSqueeze && !row.brkUp && !row.brkDn) {
    netEdge *= efficiencyRatio < 0.14 ? 0.65 : 0.78;
    warnings.push(`Low directional efficiency (ER ${efficiencyRatio.toFixed(2)}) — choppy price noise`);
  } else if (efficiencyRatio >= 0.36 && Math.abs(netEdge) >= 0.5 && Math.abs(distEma200Atr) <= 3.3) {
    netEdge += Math.sign(netEdge) * 0.3;
  }

  // 8. Multi-Timeframe Alignment (with Validated Reversal exception)
  const htfBoost = isDaytrade ? 0.6 : 0.95;
  if (htfBias === 'BULLISH') {
    if (netEdge > 0.5) {
      netEdge += htfBoost;
      reasons.push(`[MTF] ${mtfAnalysis?.summary || 'Higher-timeframe bias aligned BULLISH'}`);
    } else if (netEdge < -1.5 && !reversalOverride) {
      netEdge += 0.75;
      warnings.push('Bearish setup opposes bullish higher-timeframe trend');
    }
  } else if (htfBias === 'BEARISH') {
    if (netEdge < -0.5) {
      netEdge -= htfBoost;
      reasons.push(`[MTF] ${mtfAnalysis?.summary || 'Higher-timeframe bias aligned BEARISH'}`);
    } else if (netEdge > 1.5 && !reversalOverride) {
      netEdge -= 0.75;
      warnings.push('Bullish setup opposes bearish higher-timeframe trend');
    }
  }

  // 9. Causal Non-Redundant Alpha Sources (RS vs SPY, 52w High + 12-1 Momentum, Broad Market Regime Gate)
  const rsSnap = alphaContext?.relativeStrength;
  if (
    alphaContext?.market === 'stocks' &&
    rsSnap &&
    rsSnap.excessReturnPct !== undefined
  ) {
    const rsNorm = rsSnap.normalized;
    if (netEdge > 0.2) {
      if (rsNorm >= ALPHA_WEIGHTS.RS_STRONG_THRESHOLD) {
        netEdge += rsNorm * ALPHA_WEIGHTS.RS_POS_BONUS;
        reasons.push(
          `[RELATIVE STRENGTH] Outperforming SPY (+${rsSnap.excessReturnPct}% 63d excess${
            rsSnap.ratioNear50dHigh ? ', near 50d RS high' : ''
          })`
        );
      } else if (rsNorm <= ALPHA_WEIGHTS.RS_NEG_THRESHOLD) {
        netEdge += rsNorm * ALPHA_WEIGHTS.RS_NEG_PENALTY;
        warnings.push(`Underperforming SPY (${rsSnap.excessReturnPct}% 63d relative strength)`);
      }
    } else if (netEdge < -0.2) {
      if (rsNorm <= ALPHA_WEIGHTS.RS_NEG_THRESHOLD) {
        netEdge += rsNorm * ALPHA_WEIGHTS.RS_POS_BONUS;
        reasons.push(`[RELATIVE STRENGTH] Lagging SPY (${rsSnap.excessReturnPct}% 63d relative weakness)`);
      } else if (rsNorm >= ALPHA_WEIGHTS.RS_STRONG_THRESHOLD) {
        netEdge += rsNorm * ALPHA_WEIGHTS.RS_NEG_PENALTY;
      }
    }
  }

  if (
    alphaContext?.enable52wAndMomentum12_1 !== false &&
    row.distanceFrom52wHigh !== undefined &&
    row.momentum12_1 !== undefined
  ) {
    const dist52 = row.distanceFrom52wHigh;
    const mom12_1 = row.momentum12_1;
    if (netEdge > 0.2) {
      if (
        dist52 >= ALPHA_WEIGHTS.HIGH_52W_NEAR_THRESHOLD &&
        mom12_1 >= ALPHA_WEIGHTS.MOM_12_1_STRONG_POS
      ) {
        netEdge += ALPHA_WEIGHTS.MOM_52W_BONUS;
        reasons.push(
          `[MOMENTUM·52W] Near 52w high (${(dist52 * 100).toFixed(1)}%) with +${(mom12_1 * 100).toFixed(1)}% 12-1 momentum`
        );
      } else if (
        dist52 <= ALPHA_WEIGHTS.HIGH_52W_DEEP_OFF_THRESHOLD &&
        mom12_1 <= ALPHA_WEIGHTS.MOM_12_1_STRONG_NEG
      ) {
        netEdge -= ALPHA_WEIGHTS.MOM_52W_BONUS;
      }
    } else if (netEdge < -0.2) {
      if (
        dist52 <= ALPHA_WEIGHTS.HIGH_52W_DEEP_OFF_THRESHOLD &&
        mom12_1 <= ALPHA_WEIGHTS.MOM_12_1_STRONG_NEG
      ) {
        netEdge -= ALPHA_WEIGHTS.MOM_52W_BONUS;
        reasons.push(
          `[MOMENTUM·52W] Weak 52w trend (${(dist52 * 100).toFixed(1)}% off high, ${(mom12_1 * 100).toFixed(1)}% 12-1 mom)`
        );
      } else if (
        dist52 >= ALPHA_WEIGHTS.HIGH_52W_NEAR_THRESHOLD &&
        mom12_1 >= ALPHA_WEIGHTS.MOM_12_1_STRONG_POS
      ) {
        netEdge += ALPHA_WEIGHTS.MOM_52W_BONUS;
      }
    }
  }

  if (alphaContext?.market === 'stocks' && alphaContext.marketContext) {
    if (alphaContext.marketContext.regime === 'RISK_OFF' && netEdge > 0) {
      netEdge -= ALPHA_WEIGHTS.RISK_OFF_LONG_PENALTY;
    } else if (alphaContext.marketContext.regime === 'RISK_ON' && netEdge < 0) {
      netEdge += ALPHA_WEIGHTS.RISK_ON_SHORT_PENALTY;
    } else if (
      !isDaytrade &&
      !alphaContext.marketContext.spyAboveEma200 &&
      (rsi < 36 || (alphaContext.marketContext.vixAboveAvg20 === true && rsi < 40)) &&
      netEdge < -0.25
    ) {
      netEdge += 1.25;
      warnings.push('Macro capitulation / elevated VIX rebound risk — avoid shorting lows');
    }
  }

  if (
    isDaytrade &&
    alphaContext?.market === 'stocks' &&
    netEdge > 0 &&
    !reversalOverride &&
    !structure?.inDemandZone &&
    (rsi >= 72 ||
      distEma21Atr > 2.25 ||
      (row.roc10 ?? 0) >= 5.0 ||
      (distEma200Atr > 3.2 && rsi >= 66))
  ) {
    netEdge = Math.min(netEdge, 1.4);
  }

  const clampedRaw = Math.max(-7, Math.min(7, netEdge));
  const score = Math.round(clampedRaw);

  // Pillar count summary for agreement tracking
  const pillars = [trendSignal, structSignal, momSignal, volSignal, htfBias === 'BULLISH' ? 1 : htfBias === 'BEARISH' ? -1 : 0];
  for (const pv of pillars) {
    if (score >= 0) {
      if (pv > 0.25) alignedPillars++;
      else if (pv < -0.25) opposingPillars++;
    } else {
      if (pv < -0.25) alignedPillars++;
      else if (pv > 0.25) opposingPillars++;
    }
  }

  const nonMinorWarnCount = warnings.length;

  // Calibrated directional qualification rules (high precision, avoids late parabolic chases while preserving steady trends & real breakouts)
  const ema21CtrlBull = row.emaFast === undefined || price >= row.emaFast || reversalOverride;
  const ema21CtrlBear = row.emaFast === undefined || price <= row.emaFast || reversalOverride;
  const volCtrlStrongBull = !hasRealVolume || isDaytrade || volRating <= 8;
  const volCtrlAnyBull = !hasRealVolume || isDaytrade || volRating <= 9;
  const volCtrlStrongBear = !hasRealVolume || isDaytrade || volRating <= 8;
  const volCtrlAnyBear = !hasRealVolume || isDaytrade || volRating <= 9;
  const macroHeadroomStrongBull =
    row.emaSlow === undefined ||
    distEma200Atr <= 4.4 ||
    (distEma21Atr <= 2.9 && rsi <= 77 && volRating <= 7) ||
    (clampedRaw >= 3.0 &&
      distEma21Atr <= 3.2 &&
      rsi <= 77 &&
      volRating <= 7);
  const macroHeadroomBear =
    row.emaSlow === undefined ||
    distEma200Atr >= -4.0 ||
    (distEma21Atr >= -2.9 && rsi >= 31 && volRating <= 7) ||
    (clampedRaw <= -2.8 && distEma21Atr >= -3.2 && rsi >= 30 && volRating <= 7);

  const bullRevStrong = bullRevHits >= 3 || (bullRevHits >= 2 && macdBullRev);
  const bearRevStrong = bearRevHits >= 3 || (bearRevHits >= 2 && macdBearRev);
  const adxStrongBullOk =
    adx >= 10.5 || ((bbSqueeze || row.brkUp || bullRevHits >= 2 || donBullTrend) && adx >= 8);
  const adxStrongBearOk =
    adx >= 11.5 || ((bbSqueeze || row.brkDn || bearRevHits >= 2 || donBearTrend) && adx >= 8.5);
  const diBullOk = diSpread >= -6 || bullRevStrong || donBullTrend || clampedRaw >= 3.0;
  const diBearOk = diSpread <= 4 || bearRevStrong || donBearTrend || clampedRaw <= -3.0;
  const bullTrendFrameOk =
    donBullTrend ||
    row.brkUp ||
    bullRevHits >= 2 ||
    inFib ||
    inVa ||
    Boolean(structure?.inDemandZone) ||
    trendSignal > 0.1 ||
    clampedRaw >= 3.0;
  const bearTrendFrameOk =
    donBearTrend ||
    row.brkDn ||
    bearRevHits >= 2 ||
    inFib ||
    inVa ||
    Boolean(structure?.inSupplyZone) ||
    trendSignal < -0.1 ||
    clampedRaw <= -3.0;
  const bearCounterMacroRisk =
    !isDaytrade &&
    alphaContext?.market === 'stocks' &&
    !reversalOverride &&
    bearRevHits < 2 &&
    row.emaSlow !== undefined &&
    price > row.emaSlow &&
    htfBias === 'BULLISH';
  const bearBounceTrap =
    row.emaSlow !== undefined &&
    price < row.emaSlow &&
    rsi > 60 &&
    rsi > prevRsi &&
    !(structure?.bos === 'BEARISH' && row.brkDn);
  const sellMacroCapitulationTrap = Boolean(
    !isDaytrade &&
      alphaContext?.market === 'stocks' &&
      alphaContext.marketContext &&
      !alphaContext.marketContext.spyAboveEma200 &&
      (rsi < 31 || (alphaContext.marketContext.vixAboveAvg20 === true && rsi < 35))
  );
  const erStrongBullOk =
    efficiencyRatio >= 0.12 || Boolean(row.brkUp || bbSqueeze || bullRevHits >= 2 || structure?.inDemandZone || clampedRaw >= 3.2);
  const erStrongBearOk =
    efficiencyRatio >= 0.12 || Boolean(row.brkDn || bbSqueeze || bearRevHits >= 2 || structure?.inSupplyZone || clampedRaw <= -3.2);

  const bullMomOk = isDaytrade
    ? distEma21Atr <= 1.95 && rsi <= 75 && (rsi >= 38 || bullRevStrong || Boolean(structure?.inDemandZone))
    : rsi >= 45 ||
      (clampedRaw >= 2.2 && ema21CtrlBull && rsi >= 41) ||
      Boolean(row.brkUp && distEma21Atr <= 2.5 && (!hasRealVolume || relVol >= 0.85)) ||
      (bullRevStrong && rsi >= 41) ||
      (bbSqueeze && rsi >= 44);
  const calmHighQualBull =
    volCtrlStrongBull &&
    macroHeadroomStrongBull &&
    ema21CtrlBull &&
    adxStrongBullOk &&
    erStrongBullOk &&
    diBullOk &&
    bullTrendFrameOk &&
    bullMomOk &&
    (isDaytrade || row.emaSlow === undefined || price > row.emaSlow || ema200CrossBull || bullRevStrong) &&
    (isDaytrade || (row.roc10 ?? 0) < 16.5 || bullRevStrong || (!hasRealVolume || relVol >= 1.2)) &&
    (htfBias !== 'BEARISH' || reversalOverride || clampedRaw >= 1.75) &&
    rsi <= 79 &&
    nonMinorWarnCount <= (clampedRaw >= 2.5 ? 7 : 6);

  const bearRiskOnCounter =
    !isDaytrade &&
    alphaContext?.market === 'stocks' &&
    alphaContext.marketContext?.regime === 'RISK_ON' &&
    !(bearRevHits >= 2 && row.emaSlow !== undefined && price < row.emaSlow && rsi >= 32) &&
    !(row.emaSlow !== undefined && price < row.emaSlow && clampedRaw <= -1.75 && rsi >= 32);

  const bearRsiFloorOk = isDaytrade
    ? rsi >= 30
    : rsi >= 30 || Boolean((row.brkDn || clampedRaw <= -2.0) && rsi >= 26);
  const highQualBear =
    volCtrlStrongBear &&
    macroHeadroomBear &&
    ema21CtrlBear &&
    adxStrongBearOk &&
    erStrongBearOk &&
    diBearOk &&
    bearTrendFrameOk &&
    !bearRiskOnCounter &&
    !bearBounceTrap &&
    !sellMacroCapitulationTrap &&
    !bearCounterMacroRisk &&
    (row.emaSlow === undefined || price <= row.emaSlow || bearRevHits >= 2 || reversalOverride) &&
    (htfBias !== 'BULLISH' || reversalOverride || clampedRaw <= -1.75) &&
    bearRsiFloorOk &&
    rsi <= 67 &&
    nonMinorWarnCount <= (clampedRaw <= -2.5 ? 7 : 6);

  const anyBuyAdxOk =
    adx >= 8 ||
    ((row.brkUp || bbSqueeze || bullRevHits >= 2 || Boolean(structure?.inDemandZone) || donBullTrend) &&
      adx >= 5.5);
  const anySellAdxOk =
    adx >= 9 ||
    ((row.brkDn || bbSqueeze || bearRevHits >= 2 || Boolean(structure?.inSupplyZone) || donBearTrend) &&
      adx >= 6.5);
  const sellRiskOnAboveEma200 =
    bearRiskOnCounter &&
    bearRevHits < 2 &&
    (row.emaSlow === undefined || price >= row.emaSlow);
  const sellMacroBlocked =
    (bearCounterMacroRisk && !(clampedRaw <= -2.5 && bearRevHits >= 2)) ||
    bearBounceTrap ||
    sellMacroCapitulationTrap ||
    (bearRiskOnCounter &&
      (row.emaSlow === undefined || price >= row.emaSlow || clampedRaw > -1.75));

  let finalScore = score;
  let signal: SignalType;
  if (score >= 3 || clampedRaw >= 1.75) {
    if (calmHighQualBull) {
      signal = 'STRONG BUY';
      if (finalScore < 3) finalScore = 3;
    } else if (anyBuyAdxOk) {
      signal = 'BUY / BULLISH BIAS';
      if (finalScore > 2) finalScore = 2;
    } else {
      signal = 'NEUTRAL / WAIT';
      finalScore = 0;
    }
  } else if (
    clampedRaw >= (isDaytrade ? 0.75 : 0.55) &&
    (ema21CtrlBull || clampedRaw >= 1.0 || (isDaytrade && rsi <= 58)) &&
    (isDaytrade
      ? distEma21Atr <= 1.95 && (rsi >= 40 || bullRevHits >= 2 || Boolean(structure?.inDemandZone))
      : rsi >= 44 || bullRevHits >= 2 || Boolean(row.brkUp) || Boolean(structure?.inDemandZone) || clampedRaw >= 1.55) &&
    volCtrlAnyBull &&
    anyBuyAdxOk
  ) {
    signal = 'BUY / BULLISH BIAS';
    if (finalScore < 1) finalScore = 1;
  } else if ((score <= -3 && clampedRaw <= -1.75) || (highQualBear && clampedRaw <= -1.7)) {
    if (highQualBear) {
      signal = 'STRONG SELL';
      if (finalScore > -3) finalScore = -3;
    } else if (!volCtrlAnyBear || sellRiskOnAboveEma200 || bearBounceTrap || sellMacroCapitulationTrap || !bearRsiFloorOk) {
      signal = 'NEUTRAL / WAIT';
      finalScore = 0;
    } else if (anySellAdxOk && !sellMacroBlocked) {
      signal = 'SELL / BEARISH BIAS';
      if (finalScore < -2) finalScore = -2;
    } else {
      signal = 'NEUTRAL / WAIT';
      finalScore = 0;
    }
  } else if (
    clampedRaw <= (isDaytrade ? -0.80 : -0.60) &&
    (ema21CtrlBear || (!isDaytrade && clampedRaw <= -1.0) || clampedRaw <= -2.0) &&
    (!isDaytrade || rsi > 40 || bearRevHits >= 2 || Boolean(row.brkDn)) &&
    !(isDaytrade && htfBias === 'BULLISH' && row.emaSlow !== undefined && price > row.emaSlow && bearRevHits < 2) &&
    volCtrlAnyBear &&
    anySellAdxOk &&
    !sellRiskOnAboveEma200 &&
    !bearBounceTrap &&
    !sellMacroCapitulationTrap &&
    bearRsiFloorOk &&
    !sellMacroBlocked
  ) {
    signal = 'SELL / BEARISH BIAS';
    if (finalScore > -1) finalScore = -1;
  } else {
    signal = 'NEUTRAL / WAIT';
    finalScore = 0;
  }

  // POC + RSI wait rule applies only to mild ambiguous swings, never blocking clear directional setups
  if (
    blockPrematureBullByPoc &&
    (signal === 'STRONG BUY' || signal === 'BUY / BULLISH BIAS') &&
    !trendTrioBull &&
    clampedRaw < 0.80
  ) {
    signal = 'NEUTRAL / WAIT';
    finalScore = 0;
  }
  if (
    blockPrematureBearByPoc &&
    (signal === 'STRONG SELL' || signal === 'SELL / BEARISH BIAS') &&
    !trendTrioBear &&
    !(row.emaSlow !== undefined && price < row.emaSlow && ema1Below9) &&
    clampedRaw > -0.80
  ) {
    signal = 'NEUTRAL / WAIT';
    finalScore = 0;
  }

  // Empirical Confidence Calibration: rewards verified trend momentum, ADX, breakout structure & macro alignment
  let conf = 36 + (alignedPillars / 5) * 28 - opposingPillars * 5;
  if (
    alphaContext?.market === 'stocks' &&
    alphaContext.marketContext?.regime === 'RISK_OFF' &&
    (signal === 'STRONG BUY' || signal === 'BUY / BULLISH BIAS' || finalScore > 0)
  ) {
    if (!warnings.includes('Broad market in risk-off regime')) {
      warnings.push('Broad market in risk-off regime');
    }
  }
  const notExtendedMacro =
    finalScore >= 0 ? distEma200Atr <= 3.6 : distEma200Atr >= -3.1;
  if (adx >= 24) conf += 8;
  else if (adx >= 18) conf += 4;
  else if (adx >= 13) conf += 1;
  else conf -= 5;

  if (finalScore > 0) {
    if (rsi >= 51 && rsi <= 75 && distEma21Atr <= (isDaytrade ? 1.55 : 1.95)) conf += 10;
    else if (rsi <= 35 && (rsi > prevRsi || bullRevHits >= 1 || divergence === 'bullish')) conf += 7;
    else if (rsi < 42 && !row.brkUp && bullRevHits < 2) conf -= 5;
    else if (rsi > 78) conf -= 6;
    if (distEma21Atr > 0.1 && distEma21Atr <= (isDaytrade ? 1.45 : 1.9)) conf += 6;
    else if (distEma21Atr > (isDaytrade ? 1.65 : 2.2)) conf -= 6;
    if ((row.brkUp && distEma21Atr <= 1.6) || structure?.bos === 'BULLISH') conf += 5;
    if (alphaContext?.marketContext?.spyAboveEma200 === true) conf += 4;
    else if (alphaContext?.marketContext?.spyAboveEma200 === false) conf -= 2;
  } else if (finalScore < 0) {
    if (adx >= 20 && rsi >= 28 && rsi <= 58) conf += 9;
    else if (rsi >= 70 && (rsi < prevRsi || bearRevHits >= 1 || divergence === 'bearish')) conf += 7;
    else if (adx < 15) conf -= 5;
    if (sellMacroCapitulationTrap) conf -= 8;
    if (distEma21Atr <= 0.3 && distEma21Atr >= -1.8 && rsi >= 32) conf += 4;
  }

  if (Math.abs(distEma21Atr) > 3.0) conf -= 7;
  if (efficiencyRatio >= 0.36 && notExtendedMacro) conf += 4;
  else if (efficiencyRatio < 0.2) conf -= 5;

  if (mtfAnalysis) conf -= Math.round(mtfAnalysis.confidencePenalty * 0.65);
  if ((finalScore > 0 && htfBias === 'BULLISH') || (finalScore < 0 && htfBias === 'BEARISH')) conf += 5;
  if (finalScore > 0 && donBullTrend) conf += 3;
  if (finalScore < 0 && donBearTrend) conf += 3;
  if (finalScore > 0 && fwSrBull) conf += 3;
  if (finalScore < 0 && fwSrBear) conf += 3;
  if ((bbSqueeze || row.ttmSqueeze) && Math.abs(finalScore) >= 2) conf += 4;
  conf -= Math.min(10, warnings.length * 2);
  if (finalScore === 0) conf = Math.min(conf, 48);

  const confidence = Math.round(Math.max(15, Math.min(95, conf)));
  const grade = classifyConvictionGrade(confidence, Math.abs(finalScore));

  const bullAlignedCount =
    (fwEntryBull ? 1 : 0) + (donBullTrend || trendTrioBull ? 1 : 0) + (fwSrBull ? 1 : 0) + (bullRevHits >= 2 ? 1 : 0);
  const bearAlignedCount =
    (fwEntryBear ? 1 : 0) + (donBearTrend || trendTrioBear ? 1 : 0) + (fwSrBear ? 1 : 0) + (bearRevHits >= 2 ? 1 : 0);

  const activeRevSignals =
    bullRevHits >= bearRevHits ? bullRevList : bearRevList;

  const reversalDetails: ReversalSignalDetails = {
    pocZoneState,
    pocTarget,
    ema200Cross,
    buyerSellerVwapBias,
    volumeExhaustion,
    momentumExhaustion,
    activeSignals: activeRevSignals,
  };

  const framework: FrameworkBreakdown = {
    entry: {
      alignedBull: fwEntryBull,
      alignedBear: fwEntryBear,
      scoreDelta: Number(fwEntryDelta.toFixed(2)),
      summary: fwEntryBull
        ? 'Fib + VP support'
        : fwEntryBear
        ? 'Fib + VP resistance'
        : inFib || inVa
        ? 'Inside zone'
        : 'Mid-range',
    },
    trend: {
      alignedBull: donBullTrend || trendTrioBull,
      alignedBear: donBearTrend || trendTrioBear,
      scoreDelta: Number(fwTrendDelta.toFixed(2)),
      summary: trendTrioBull
        ? `VWAP + Supertrend + EMA1/9 Bull (${Math.round(donPos * 100)}%)`
        : trendTrioBear
        ? `VWAP + Supertrend + EMA1/9 Bear (${Math.round(donPos * 100)}%)`
        : donBullTrend
        ? `EMA21 + Donchian Bull (${Math.round(donPos * 100)}%)`
        : donBearTrend
        ? `EMA21 + Donchian Bear (${Math.round(donPos * 100)}%)`
        : `Mixed (${Math.round(donPos * 100)}% Donchian)`,
    },
    supportResistance: {
      alignedBull: fwSrBull,
      alignedBear: fwSrBear,
      scoreDelta: Number(fwSrDelta.toFixed(2)),
      summary:
        row.emaSlow !== undefined
          ? `EMA200 ${distEma200Atr >= 0 ? '+' : ''}${distEma200Atr.toFixed(1)} ATR · RSI ${rsi.toFixed(0)}`
          : `RSI ${rsi.toFixed(0)}`,
    },
    trendReversal: {
      alignedBull: bullRevHits >= 2,
      alignedBear: bearRevHits >= 2,
      scoreDelta: Number(fwRevDelta.toFixed(2)),
      bullComponents: bullRevHits,
      bearComponents: bearRevHits,
      signals: activeRevSignals,
      pocZoneState,
      pocTarget,
      summary:
        bullRevHits >= bearRevHits && bullRevHits >= 2
          ? `Bull ${bullRevHits} (${bullRevList.slice(0, 4).join('+')})`
          : bearRevHits > bullRevHits && bearRevHits >= 2
          ? `Bear ${bearRevHits} (${bearRevList.slice(0, 4).join('+')})`
          : pocZoneState === 'WAIT_FOR_RSI_EXTREME'
          ? `Wait for RSI extreme near ${formatPrice(pocTarget)}`
          : 'No active reversal trigger',
    },
    bullAlignedCount,
    bearAlignedCount,
  };

  return {
    score: finalScore,
    rawScore: Number(clampedRaw.toFixed(2)),
    confidence,
    grade,
    regime,
    signal,
    reasons,
    warnings,
    framework,
    reversalDetails,
    pocZoneState,
    pocTarget,
  };
}

/**
 * Compute Structural Stop Loss, Take Profit 1 & 2, Entry Zone, and R:R Ratio
 */
export function computeStructuralTradePlan(
  candles: OHLCV[],
  price: number,
  atr: number,
  signal: SignalType,
  emaFast: number | undefined,
  emaMid: number | undefined,
  vwap: number | undefined,
  fib: FibLevels | null,
  vp: VolumeProfileResult | null,
  tradeStyle: TradeStyle = 'swing',
  market: MarketType = 'stocks',
  absScore: number = 2,
  pocRule?: { pocZoneState?: PocZoneState; pocTarget?: number | null }
): {
  entryZone: { low: number; high: number } | null;
  stopLoss: number | null;
  takeProfit: number | null;
  takeProfit2: number | null;
  tpPct: number | null;
  tp2Pct: number | null;
  slPct: number | null;
  riskReward: number | null;
} {
  if (signal === 'NEUTRAL / WAIT' || atr <= 0 || price <= 0) {
    return {
      entryZone: null,
      stopLoss: null,
      takeProfit: null,
      takeProfit2: null,
      tpPct: null,
      tp2Pct: null,
      slPct: null,
      riskReward: null,
    };
  }

  const isSwing = tradeStyle === 'swing';
  const lookbackPivot = isSwing ? 20 : 10;
  const lookbackStructure = isSwing ? 120 : 240;

  const pivotStart = Math.max(0, candles.length - lookbackPivot);
  const structStart = Math.max(0, candles.length - lookbackStructure);
  let swingLowPivot = Infinity;
  let swingHighPivot = -Infinity;
  for (let i = pivotStart; i < candles.length; i++) {
    const c = candles[i];
    if (c.low < swingLowPivot) swingLowPivot = c.low;
    if (c.high > swingHighPivot) swingHighPivot = c.high;
  }

  let swingHighStruct = -Infinity;
  let swingLowStruct = Infinity;
  for (let i = structStart; i < candles.length; i++) {
    const c = candles[i];
    if (c.high > swingHighStruct) swingHighStruct = c.high;
    if (c.low < swingLowStruct) swingLowStruct = c.low;
  }

  const fibRange = fib ? Math.max(0, fib.high - fib.low) : 0;
  const fibExt127Up = fib ? fib.high + 0.272 * fibRange : price + 4.5 * atr;
  const fibExt162Up = fib ? fib.high + 0.618 * fibRange : price + 7.0 * atr;
  const fibExt127Dn = fib ? Math.max(0.000001, fib.low - 0.272 * fibRange) : Math.max(0.000001, price - 4.5 * atr);
  const fibExt162Dn = fib ? Math.max(0.000001, fib.low - 0.618 * fibRange) : Math.max(0.000001, price - 7.0 * atr);

  const isLong = signal === 'STRONG BUY' || signal === 'BUY / BULLISH BIAS';
  const convBonus = absScore >= 4 ? 0.5 : absScore >= 3 ? 0.25 : 0;
  const atrPct = atr / price;
  const rawUpRoomPct = (Math.max(swingHighStruct, fibExt162Up) - price) / price;
  const rawDnRoomPct = (price - Math.min(swingLowStruct, fibExt162Dn)) / price;
  const isHighVolDay =
    !isSwing &&
    (atrPct >= 0.018 || (atrPct >= 0.010 && (isLong ? rawUpRoomPct : rawDnRoomPct) >= 0.22));

  if (isLong) {
    const structSlCandidates = [swingLowPivot - (isSwing ? 0.35 : 0.25) * atr];
    if (vp && !vp.isTickEstimated && vp.VAL < price && price - vp.VAL <= (isSwing ? 3.2 : 2.0) * atr) {
      structSlCandidates.push(vp.VAL - 0.3 * atr);
    }
    if (isSwing && emaMid && emaMid < price && price - emaMid <= 3.2 * atr) {
      structSlCandidates.push(emaMid - 0.35 * atr);
    }
    if (!isSwing && vwap && vwap < price && price - vwap <= 1.8 * atr) {
      structSlCandidates.push(vwap - 0.3 * atr);
    }

    const rawStructSl = Math.min(...structSlCandidates);
    const minRiskDist = isSwing
      ? Math.max(1.35 * atr, price * 0.018)
      : Math.max(1.25 * atr, price * 0.0085);
    const maxRiskDist = isSwing
      ? Math.min(price * 0.055, Math.max(1.75 * atr, price * 0.028))
      : isHighVolDay
      ? Math.min(price * 0.14, Math.max(3.2 * atr, price * 0.045))
      : Math.min(price * 0.05, Math.max(2.2 * atr, price * 0.016));

    const minRiskSl = price - minRiskDist;
    const maxRiskSl = price - Math.max(minRiskDist, maxRiskDist);
    const stopLoss = Math.max(0.000001, Math.max(maxRiskSl, Math.min(minRiskSl, rawStructSl)));
    const risk = Math.max(atr * 0.6, price - stopLoss);

    const minRR = isSwing ? (absScore >= 4 ? 2.15 : 1.82) : isHighVolDay ? 2.0 : absScore >= 4 ? 2.02 : 1.7;
    const minTp1 = price + minRR * risk;
    const tp1Fallback =
      price + (isSwing ? 2.5 + convBonus * 0.5 : isHighVolDay ? 3.6 + convBonus : 2.4 + convBonus * 0.4) * atr;
    const tp1StructPool: number[] = [tp1Fallback];
    if (vp && !vp.isTickEstimated && vp.VAH > minTp1) tp1StructPool.push(vp.VAH);
    if (swingHighStruct > minTp1) tp1StructPool.push(swingHighStruct);
    if ((isSwing || isHighVolDay) && fibExt127Up > minTp1) tp1StructPool.push(fibExt127Up);

    const validTp1Targets = tp1StructPool.filter((t) => Number.isFinite(t) && t >= minTp1);
    const structTp1 = validTp1Targets.length > 0 ? Math.min(...validTp1Targets) : minTp1;
    const maxTp1Cap = price + (isSwing ? (absScore >= 4 ? 2.3 : 1.95) : isHighVolDay ? 2.8 : 2.2) * risk;
    const usePocTpBull =
      pocRule?.pocZoneState === 'BELOW_POC_OVERSOLD' &&
      typeof pocRule.pocTarget === 'number' &&
      Number.isFinite(pocRule.pocTarget) &&
      pocRule.pocTarget > price + 0.35 * atr;
    const takeProfit = usePocTpBull
      ? pocRule!.pocTarget!
      : Math.max(minTp1, Math.min(maxTp1Cap, structTp1));

    const tp2Base = Math.max(
      takeProfit + (isSwing ? 2.0 : 1.4) * risk,
      price + (isSwing ? 5.0 : isHighVolDay ? 4.8 : 3.6) * risk
    );
    const takeProfit2 = isSwing
      ? Math.max(tp2Base, fibExt162Up)
      : isHighVolDay
      ? Math.max(tp2Base, fibExt162Up, swingHighStruct)
      : tp2Base;

    const pullAnchor =
      !isSwing && vwap && vwap < price
        ? Math.max(vwap, price - 0.65 * atr)
        : emaFast && emaFast < price
        ? Math.max(emaFast, price - (isSwing ? 0.9 : 0.55) * atr)
        : price - (isSwing ? 0.5 : 0.35) * atr;
    const fibLow = fib ? Math.min(fib.levels['38.2'], fib.levels['61.8']) : pullAnchor;
    const vpAnchorLow =
      vp && !vp.isTickEstimated && vp.VAL < price && vp.VAL >= price - 1.3 * atr
        ? vp.VAL
        : vp && !vp.isTickEstimated && vp.POC < price && vp.POC >= price - 1.1 * atr
        ? vp.POC
        : pullAnchor;
    const zoneLow = Math.max(
      stopLoss + 0.3 * atr,
      Math.min(
        pullAnchor,
        vpAnchorLow,
        fibLow < price ? Math.max(fibLow, price - 1.1 * atr) : pullAnchor
      )
    );
    const zoneHigh = price + (isSwing ? 0.25 : 0.12) * atr;

    return {
      entryZone: { low: zoneLow, high: zoneHigh },
      stopLoss,
      takeProfit,
      takeProfit2,
      tpPct: Number((((takeProfit - price) / price) * 100).toFixed(2)),
      tp2Pct: Number((((takeProfit2 - price) / price) * 100).toFixed(2)),
      slPct: Number((((price - stopLoss) / price) * 100).toFixed(2)),
      riskReward: Number(((takeProfit - price) / risk).toFixed(2)),
    };
  } else {
    const structSlCandidates = [swingHighPivot + (isSwing ? 0.35 : 0.25) * atr];
    if (vp && !vp.isTickEstimated && vp.VAH > price && vp.VAH - price <= (isSwing ? 3.2 : 2.0) * atr) {
      structSlCandidates.push(vp.VAH + 0.3 * atr);
    }
    if (isSwing && emaMid && emaMid > price && emaMid - price <= 3.2 * atr) {
      structSlCandidates.push(emaMid + 0.35 * atr);
    }
    if (!isSwing && vwap && vwap > price && vwap - price <= 1.8 * atr) {
      structSlCandidates.push(vwap + 0.3 * atr);
    }

    const rawStructSl = Math.max(...structSlCandidates);
    const minRiskDist = isSwing
      ? Math.max(1.35 * atr, price * 0.018)
      : Math.max(1.25 * atr, price * 0.0085);
    const maxRiskDist = isSwing
      ? Math.min(price * 0.055, Math.max(1.75 * atr, price * 0.028))
      : isHighVolDay
      ? Math.min(price * 0.14, Math.max(3.2 * atr, price * 0.045))
      : Math.min(price * 0.05, Math.max(2.2 * atr, price * 0.016));

    const minRiskSl = price + minRiskDist;
    const maxRiskSl = price + Math.max(minRiskDist, maxRiskDist);
    const stopLoss = Math.min(maxRiskSl, Math.max(minRiskSl, rawStructSl));
    const risk = Math.max(atr * 0.6, stopLoss - price);

    const minRR = isSwing ? (absScore >= 4 ? 2.15 : 1.82) : isHighVolDay ? 2.0 : absScore >= 4 ? 2.02 : 1.7;
    const minTp1 = price - minRR * risk;
    const tp1Fallback =
      price - (isSwing ? 2.5 + convBonus * 0.5 : isHighVolDay ? 3.6 + convBonus : 2.4 + convBonus * 0.4) * atr;
    const tp1StructPool: number[] = [tp1Fallback];
    if (vp && !vp.isTickEstimated && vp.VAL < minTp1) tp1StructPool.push(vp.VAL);
    if (swingLowStruct < minTp1) tp1StructPool.push(swingLowStruct);
    if ((isSwing || isHighVolDay) && fibExt127Dn < minTp1) tp1StructPool.push(fibExt127Dn);

    const shortFloorTp1 = price * 0.35;
    const shortFloorTp2 = price * 0.2;
    const validTp1Targets = tp1StructPool.filter((t) => Number.isFinite(t) && t <= minTp1 && t >= shortFloorTp1);
    const structTp1 = validTp1Targets.length > 0 ? Math.max(...validTp1Targets) : minTp1;
    const maxTp1Cap = Math.max(shortFloorTp1, price - (isSwing ? (absScore >= 4 ? 2.3 : 1.95) : isHighVolDay ? 2.8 : 2.2) * risk);
    const usePocTpBear =
      pocRule?.pocZoneState === 'ABOVE_POC_OVERBOUGHT' &&
      typeof pocRule.pocTarget === 'number' &&
      Number.isFinite(pocRule.pocTarget) &&
      pocRule.pocTarget < price - 0.35 * atr;
    const takeProfit = usePocTpBear
      ? Math.max(shortFloorTp1, pocRule!.pocTarget!)
      : Math.max(shortFloorTp1, Math.min(minTp1, Math.max(maxTp1Cap, structTp1)));

    const tp2Base = Math.max(
      shortFloorTp2,
      Math.min(takeProfit - (isSwing ? 1.2 : 1.1) * risk, price - (isSwing ? 3.4 : isHighVolDay ? 4.2 : 3.2) * risk)
    );
    const takeProfit2 = isSwing
      ? Math.max(shortFloorTp2, Math.min(tp2Base, Math.max(shortFloorTp2, price - 7.0 * risk, fibExt162Dn)))
      : isHighVolDay
      ? Math.max(shortFloorTp2, Math.min(tp2Base, Math.max(shortFloorTp2, price - 7.5 * risk, Math.min(fibExt162Dn, swingLowStruct))))
      : tp2Base;

    const bounceAnchor =
      !isSwing && vwap && vwap > price
        ? Math.min(vwap, price + 0.65 * atr)
        : emaFast && emaFast > price
        ? Math.min(emaFast, price + (isSwing ? 0.9 : 0.55) * atr)
        : price + (isSwing ? 0.5 : 0.35) * atr;
    const fibHigh = fib ? Math.max(fib.levels['38.2'], fib.levels['61.8']) : bounceAnchor;
    const vpAnchorHigh =
      vp && !vp.isTickEstimated && vp.VAH > price && vp.VAH <= price + 1.3 * atr
        ? vp.VAH
        : vp && !vp.isTickEstimated && vp.POC > price && vp.POC <= price + 1.1 * atr
        ? vp.POC
        : bounceAnchor;
    const zoneLow = Math.max(0.000001, price - (isSwing ? 0.25 : 0.12) * atr);
    const zoneHigh = Math.min(
      stopLoss - 0.3 * atr,
      Math.max(
        bounceAnchor,
        vpAnchorHigh,
        fibHigh > price ? Math.min(fibHigh, price + 1.1 * atr) : bounceAnchor
      )
    );

    return {
      entryZone: { low: zoneLow, high: zoneHigh },
      stopLoss,
      takeProfit,
      takeProfit2,
      tpPct: Number((((price - takeProfit) / price) * 100).toFixed(2)),
      tp2Pct: Number((((price - takeProfit2) / price) * 100).toFixed(2)),
      slPct: Number((((stopLoss - price) / price) * 100).toFixed(2)),
      riskReward: Number(((price - takeProfit) / risk).toFixed(2)),
    };
  }
}

/**
 * Legacy-signature wrapper delegating to fixed realistic causal backtester.
 */
export function runSimpleBacktest(
  indicatorRows: IndicatorRow[],
  scoreThreshold: number = 2,
  tradeStyle: TradeStyle = 'swing',
  direction: 'long' | 'short' = 'long',
  market: MarketType = 'stocks'
): BacktestResult {
  const candles: OHLCV[] = indicatorRows.map((r) => ({
    time: r.time,
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    volume: r.volume,
  }));
  return runInstitutionalBacktest(
    {
      candles,
      emaFastSeries: indicatorRows.map((r) => r.emaFast),
      emaMidSeries: indicatorRows.map((r) => r.emaMid),
      emaSlowSeries: indicatorRows.map((r) => r.emaSlow),
      rsiSeries: indicatorRows.map((r) => r.rsi),
      atrSeries: indicatorRows.map((r) => r.atr),
      adxSeries: indicatorRows.map((r) => r.adx),
      diPlusSeries: indicatorRows.map((r) => r.diPlus),
      diMinusSeries: indicatorRows.map((r) => r.diMinus),
      macdLine: indicatorRows.map((r) => r.macd),
      signalLine: indicatorRows.map((r) => r.macdSig),
      obv: indicatorRows.map((r) => r.obv ?? 0),
      obvEma: indicatorRows.map((r) => r.obvEma),
      vwapSeries: indicatorRows.map((r) => r.vwap),
      supertrendBullSeries: indicatorRows.map((r) => r.supertrendBull),
    },
    scoreThreshold,
    tradeStyle,
    direction,
    market
  );
}

function buildQuantitativeDeskSummary(
  symbol: string,
  tradeStyle: TradeStyle,
  signal: SignalType,
  score: number,
  confidence: number,
  grade: ConvictionGrade,
  regime: RegimeAnalysis,
  adx: number,
  htfBias: HTFBias,
  price: number,
  entryZone: { low: number; high: number } | null,
  stopLoss: number | null,
  takeProfit: number | null,
  tpPct: number | null,
  slPct: number | null,
  riskReward: number | null,
  warnings: string[],
  backtest: BacktestResult,
  probabilities: SignalProbabilities,
  mlMetrics: MLPredictionMetrics
): DeskSummary {
  const modeLabel = tradeStyle === 'swing' ? 'swing-trade' : 'daytrade';
  const mlPart = mlMetrics.enabled
    ? ` Calibrated probabilities: ${probabilities.buyProbability}% BUY / ${probabilities.sellProbability}% SELL / ${probabilities.noTradeProbability}% NO TRADE (ML OOS ${mlMetrics.oosAccuracy}%, overfit risk ${mlMetrics.overfitRisk}).`
    : '';
  const verdict = `${symbol} (${modeLabel}) registers ${signal} (Grade ${grade}, ${confidence}% calibrated confidence, score ${
    score > 0 ? `+${score}` : score
  }) inside a ${regime.detailedRegime.toLowerCase()} regime (ADX ${adx.toFixed(1)}, HTF ${htfBias}, Volatility ${
    regime.volatilityRating ?? '-'
  }/10).${mlPart}`;

  let executionPlan =
    'Stand aside (NO TRADE). False-signal validation or mixed factor confluence indicates insufficient risk-adjusted edge.';
  if (signal !== 'NEUTRAL / WAIT' && entryZone && takeProfit !== null && riskReward !== null) {
    const isLong = signal.includes('BUY');
    const dir = isLong ? 'Long' : 'Short';
    const expectedSign = isLong ? 1 : -1;
    const hasQuantForecast =
      typeof probabilities.projectedPricePct === 'number' &&
      Number.isFinite(probabilities.projectedPricePct) &&
      Math.abs(probabilities.projectedPricePct) >= 0.08 &&
      Math.sign(probabilities.projectedPricePct) === expectedSign;
    const moveValPct = hasQuantForecast
      ? probabilities.projectedPricePct!
      : probabilities.expectedMovePct > 0
      ? expectedSign * probabilities.expectedMovePct
      : tpPct !== null
      ? expectedSign * Math.abs(tpPct)
      : null;
    const projPrice =
      moveValPct !== null ? Math.max(0.0001, price * (1 + moveValPct / 100)) : null;
    const signedProj =
      moveValPct !== null
        ? `${moveValPct > 0 ? '+' : ''}${moveValPct}%`
        : 'volatility-calibrated move';
    const tpStr =
      tpPct !== null ? ` (TP1 ${isLong ? '+' : '-'}${Math.abs(tpPct)}%)` : '';
    const sourceTag =
      hasQuantForecast && probabilities.projectedTargetSource
        ? ` · ${probabilities.projectedTargetSource}`
        : '';
    const projText =
      projPrice !== null ? `${formatPrice(projPrice)} (${signedProj}${sourceTag})` : signedProj;
    executionPlan = `${dir} ${modeLabel} entry zone ${formatPrice(entryZone.low)} – ${formatPrice(
      entryZone.high
    )} (last ${formatPrice(price)}). Projected price: ${projText}${tpStr}.`;
  }

  const riskWarning =
    warnings.length > 0
      ? warnings[0]
      : 'Respect structural pivot invalidation and account for round-trip spread/slippage.';

  return {
    verdict,
    executionPlan,
    riskWarning,
    source: 'quant-engine',
  };
}

export function resolveDefaultHoldDays(timeframe: Timeframe): number {
  if (timeframe === '1m' || timeframe === '5m' || timeframe === '15m' || timeframe === '30m') return 0;
  if (timeframe === '1h') return 1;
  if (timeframe === '4h') return 5;
  return 14;
}

export function resolveHorizonBars(
  holdDays: number,
  timeframe: Timeframe,
  _market: MarketType = 'stocks'
): { effectiveDays: number; targetBars: number } {
  const safeDays = Number.isFinite(holdDays) ? Math.max(0, Math.min(365, Math.round(holdDays))) : resolveDefaultHoldDays(timeframe);
  let effectiveDays: number;
  if (safeDays === 0) {
    // Average remaining intraday regular session capture window (~2.5h / 10 15m bars)
    effectiveDays = 0.38;
  } else if (safeDays === 1) {
    effectiveDays = 1.0;
  } else if (safeDays === 2) {
    effectiveDays = 1.55;
  } else {
    effectiveDays = Math.max(1, safeDays * (5 / 7));
  }

  const barsPerDay =
    timeframe === '1d'
      ? 1
      : timeframe === '4h'
      ? 2
      : timeframe === '1h'
      ? 6.5
      : timeframe === '30m'
      ? 13
      : timeframe === '15m'
      ? 26
      : timeframe === '5m'
      ? 78
      : 390;

  return {
    effectiveDays,
    targetBars: Math.max(1, effectiveDays * barsPerDay),
  };
}

/**
 * Strictly causal horizon-calibrated expected peak move magnitude (%).
 * Blends volatility-normalized causal historical Maximum Favorable Excursion (MFE)
 * over the holding horizon with ATR horizon scaling (`0..lastIdx` only).
 */
export function computeCausalHorizonExpectedMove(
  candles: OHLCV[],
  lastIdx: number,
  price: number,
  lastAtr: number,
  timeframe: Timeframe,
  market: MarketType,
  holdDays: number,
  efficiencyRatio: number
): number {
  const safePrice = Math.max(price, 1e-8);
  const atrPct = Math.max(0.05, (lastAtr / safePrice) * 100);
  const { targetBars } = resolveHorizonBars(holdDays, timeframe, market);
  const isIntradayTf =
    timeframe === '1m' || timeframe === '5m' || timeframe === '15m' || timeframe === '30m';

  // 1. EWMA close-to-close volatility (% per bar) over recent window <= lastIdx
  const volLookback = Math.min(60, lastIdx);
  const decay = timeframe === '1d' || timeframe === '4h' ? 0.90 : 0.94;
  let ewmaVar = 0;
  let ewmaWeight = 0;
  const barVols = new Float64Array(lastIdx + 1);
  const rawRets = new Float64Array(lastIdx + 1);

  for (let i = 1; i <= lastIdx; i++) {
    const prevC = candles[i - 1].close;
    const curC = candles[i].close;
    const rawPct = prevC > 0 && curC > 0 ? ((curC - prevC) / prevC) * 100 : 0;
    const clippedPct = Math.max(-4.5 * atrPct, Math.min(4.5 * atrPct, rawPct));
    rawRets[i] = clippedPct;
    if (i >= lastIdx - volLookback + 1) {
      const age = lastIdx - i;
      const w = Math.pow(decay, age);
      ewmaVar += w * clippedPct * clippedPct;
      ewmaWeight += w;
    }
  }

  // Rolling 14-bar local volatility for regime-normalizing historical forward excursions
  let sqSum = 0;
  for (let i = 1; i <= lastIdx; i++) {
    sqSum += rawRets[i] * rawRets[i];
    if (i > 14) {
      sqSum -= rawRets[i - 14] * rawRets[i - 14];
    }
    const win = Math.min(i, 14);
    barVols[i] = win > 0 ? Math.sqrt(Math.max(0, sqSum / win)) : atrPct * 0.72;
  }

  const ewmaStdBarPct = ewmaWeight > 0 ? Math.sqrt(ewmaVar / ewmaWeight) : atrPct * 0.72;
  const sigmaBlendBarPct = 0.68 * ewmaStdBarPct + 0.32 * (atrPct * 0.72);
  const horizonMfeScale = isIntradayTf ? 0.80 : timeframe === '1h' ? 0.95 : 1.22;
  const analyticAbsPct = 0.7979 * sigmaBlendBarPct * Math.sqrt(targetBars) * horizonMfeScale;

  // 2. Causal empirical directional MFE calibration at sampleH bars (<= lastIdx)
  const maxSampleH = Math.max(2, Math.floor((lastIdx - 20) / 3));
  const sampleH = Math.max(1, Math.min(Math.round(targetBars), maxSampleH));
  let empiricalScaledAbsPct = analyticAbsPct;

  if (lastIdx >= sampleH + 20) {
    const startIdx = Math.max(14, lastIdx - 220);
    const endSampleIdx = lastIdx - sampleH;
    const samples: Array<{ val: number; w: number }> = [];
    let wSum = 0;
    let weightedMean = 0;

    for (let i = startIdx; i <= endSampleIdx; i++) {
      const c0 = candles[i].close;
      if (!(c0 > 0)) continue;
      let maxH = -Infinity;
      let minL = Infinity;
      for (let k = i + 1; k <= i + sampleH; k++) {
        const b = candles[k];
        if (!b) continue;
        if (b.high > maxH) maxH = b.high;
        if (b.low < minL) minL = b.low;
      }
      if (!Number.isFinite(maxH) || !Number.isFinite(minL)) continue;
      const ref5 = candles[Math.max(0, i - 5)].close;
      const trendUp = c0 >= ref5;
      const fwdMfePct = trendUp
        ? Math.max(0, ((maxH - c0) / c0) * 100)
        : Math.max(0, ((c0 - minL) / c0) * 100);
      const localVol = Math.max(barVols[i] || sigmaBlendBarPct, sigmaBlendBarPct * 0.35, 1e-4);
      const volRatio = Math.max(0.55, Math.min(1.85, sigmaBlendBarPct / localVol));
      const normAbs = fwdMfePct * volRatio;
      const w = Math.exp((-Math.LN2 * (endSampleIdx - i)) / 70);
      samples.push({ val: normAbs, w });
      wSum += w;
      weightedMean += w * normAbs;
    }

    if (samples.length >= 10 && wSum > 0) {
      weightedMean /= wSum;
      samples.sort((a, b) => a.val - b.val);
      let cumW = 0;
      let weightedMedian = weightedMean;
      let p75Sample = weightedMean * 1.35;
      let foundMed = false;
      let found75 = false;
      let trimW = 0;
      let trimSum = 0;
      for (const s of samples) {
        cumW += s.w / wSum;
        if (!foundMed && cumW >= 0.5) {
          weightedMedian = s.val;
          foundMed = true;
        }
        if (!found75 && cumW >= 0.75) {
          p75Sample = s.val;
          found75 = true;
        }
        if (cumW <= 0.94) {
          trimW += s.w;
          trimSum += s.w * s.val;
        }
      }
      const trimmedMean = trimW > 0 ? trimSum / trimW : weightedMean;
      const baseSampleMove = 0.60 * trimmedMean + 0.40 * weightedMedian;

      // Causal expansion check on bars <= lastIdx
      let tr5 = 0;
      let tr20 = 0;
      for (let k = Math.max(0, lastIdx - 19); k <= lastIdx; k++) {
        const b = candles[k];
        const pc = k > 0 ? candles[k - 1].close : b.open;
        const tr = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
        tr20 += tr;
        if (k > lastIdx - 5) tr5 += tr;
      }
      const atr5 = tr5 / Math.max(1, Math.min(5, lastIdx + 1));
      const atr20 = tr20 / Math.max(1, Math.min(20, lastIdx + 1));
      const atrExp = atr20 > 0 ? atr5 / atr20 : 1;
      const curBar = candles[lastIdx];
      const barThrust = lastAtr > 0 && curBar ? (curBar.high - curBar.low) / lastAtr : 1;
      const c10 = candles[Math.max(0, lastIdx - 10)]?.close ?? safePrice;
      const roc10Abs = c10 > 0 ? Math.abs(((safePrice - c10) / c10) * 100) : 0;
      const expIntensity = Math.max(
        0,
        Math.min(
          1,
          0.38 * Math.max(0, Math.min(1, (atrExp - 0.96) / 0.52)) +
            0.34 * Math.max(0, Math.min(1, (barThrust - 0.92) / 1.15)) +
            0.28 * Math.max(0, Math.min(1, roc10Abs / Math.max(atrPct * 3.2, 0.8)))
        )
      );
      const tailShift = Math.max(0, Math.min(1, (expIntensity - 0.25) / 0.65));
      const typicalSampleMove =
        (1 - tailShift) * baseSampleMove + tailShift * (0.45 * baseSampleMove + 0.55 * p75Sample);
      const scaleExp = targetBars > 60 ? 0.48 : 0.5;
      empiricalScaledAbsPct =
        typicalSampleMove * Math.pow(targetBars / sampleH, scaleExp) * (0.90 + expIntensity * 0.38);
    }
  }

  const baseAbsPct = 0.65 * empiricalScaledAbsPct + 0.35 * analyticAbsPct;
  const erBoost = 1 + Math.max(-0.08, Math.min(0.14, (efficiencyRatio - 0.32) * 0.32));
  const minFloor = isIntradayTf ? 0.2 : 0.35;
  return Number(Math.max(minFloor, baseAbsPct * erBoost).toFixed(2));
}

export interface ScreenerFastGateOptions {
  wantedCalls?: Set<SignalType>;
  minConfidence?: number;
  minWinRate?: number;
  minAbsScore?: number;
  precisionMode?: 'standard';
  targetProfitPct?: number;
  maxRiskPct?: number;
}

const SCREENER_EVAL_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_SCREENER_EVAL_CACHE = 20000;

interface ScreenerPreGateCacheRecord {
  isValid: boolean;
  avgDollarVol: number; // 0 if non-stock or no volMa
  lastAdx: number;
  coarseRegime: MarketRegime;
  detailedRegime: DetailedMarketRegime;
  preSignal: SignalType;
  preAbsScore: number;
  htfBias: HTFBias;
  htfAligned: boolean;
  validatedReversalAllowed: boolean;
  initialRiskReward: number;
  bestTargetPct: number | null;
  initialSlPct: number | null | undefined;
  reachableSignalsMask?: number;
  preFalsePassed: boolean | null;
  preCriticalFalse: boolean;
  preHardWarnings: boolean;
}

interface ScreenerEvalCacheEntry {
  timestamp: number;
  len: number;
  firstTime: number;
  lastTime: number;
  lastClose: number;
  lastVolume: number;
  isFormingBar: boolean;
  evaluation?: EvaluationResult;
  preGate?: ScreenerPreGateCacheRecord;
}

const screenerEvalCache = new Map<string, ScreenerEvalCacheEntry>();

function setScreenerEvalCache(key: string, entry: ScreenerEvalCacheEntry) {
  if (screenerEvalCache.size >= MAX_SCREENER_EVAL_CACHE) {
    const oldest = screenerEvalCache.keys().next().value;
    if (oldest !== undefined) screenerEvalCache.delete(oldest);
  }
  screenerEvalCache.set(key, entry);
}

const EMPTY_PATTERN: CandlestickPatterns = {
  bullishEngulfing: false,
  bearishEngulfing: false,
  hammer: false,
  shootingStar: false,
  doji: false,
};

function computeLastSMAFromCandles(candles: OHLCV[], length: number): number | undefined {
  const n = candles.length;
  if (n < length || length <= 0) return undefined;
  let sum = 0;
  for (let i = n - length; i < n; i++) {
    sum += candles[i].close;
  }
  return sum / length;
}

function computeLastHistVolFromCandles(
  candles: OHLCV[],
  length: number = 20,
  timeframe: Timeframe = '1d'
): number | undefined {
  const n = candles.length;
  if (n < length + 1) return undefined;
  const periodsPerYear =
    timeframe === '1d'
      ? 252
      : timeframe === '4h'
      ? 252 * 2
      : timeframe === '1h'
      ? 252 * 6.5
      : timeframe === '30m'
      ? 252 * 13
      : timeframe === '15m'
      ? 252 * 26
      : timeframe === '5m'
      ? 252 * 78
      : 252 * 390;

  let sum = 0;
  const rets = new Float64Array(length);
  const start = n - length;
  for (let idx = 0, k = start; k < n; idx++, k++) {
    const ck = candles[k].close;
    const cp = candles[k - 1].close;
    const lr = ck > 0 && cp > 0 ? Math.log(ck / cp) : 0;
    rets[idx] = lr;
    sum += lr;
  }
  const mean = sum / length;
  let sq = 0;
  for (let idx = 0; idx < length; idx++) {
    const d = rets[idx] - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / Math.max(1, length - 1));
  return Number((std * Math.sqrt(periodsPerYear) * 100).toFixed(2));
}

function computeTailVolAt(
  candles: OHLCV[],
  idx: number
): { volMa: number | undefined; relVol: number; volSpike: boolean } {
  if (idx < CFG.VOL_MA_LEN - 1) {
    return { volMa: undefined, relVol: 1, volSpike: false };
  }
  let vSum = 0;
  for (let k = idx - CFG.VOL_MA_LEN + 1; k <= idx; k++) {
    vSum += candles[k].volume;
  }
  const ma = vSum / CFG.VOL_MA_LEN;
  if (ma > 0) {
    const rv = candles[idx].volume / ma;
    return { volMa: ma, relVol: rv, volSpike: rv > 1.5 };
  }
  return { volMa: ma, relVol: 1, volSpike: false };
}

/**
 * Single-pass zero-array-allocation tail indicator evaluator for Screener Phase 1.
 * Computes exact bit-identical `lastRow`, `prevRow`, and trailing 40-bar `rsiTailSeries`.
 */
function computeScreenerTailRows(
  candles: OHLCV[],
  timeframe: Timeframe
): {
  lastRow: IndicatorRow;
  prevRow: IndicatorRow;
  rsiTailSeries: (number | undefined)[];
} {
  const n = candles.length;
  const lastIdx = n - 1;
  const prevIdx = Math.max(0, lastIdx - 1);
  const rsiStartCapture = Math.max(1, lastIdx - 40);
  const rsiTailSeries: (number | undefined)[] = new Array(n).fill(undefined);

  // Constants
  const a5 = 2 / 6, a9 = 2 / 10, a12 = 2 / 13, a19 = 2 / 20, a20 = 2 / 21, a21 = 2 / 22, a26 = 2 / 27, a50 = 2 / 51, a100 = 2 / 101, a200 = 2 / 201, aSig9 = 2 / 10;
  const w10 = 1 / 10, w14 = 1 / 14;
  const macdWarmup = Math.min(n - 1, CFG.MACD_SLOW - 1);
  const adxStart = Math.min(CFG.ADX_LEN, n - 1);

  const c0 = candles[0].close;
  let s5 = 0, s9 = 0, s12 = 0, s19 = 0, s20 = 0, s21 = 0, s26 = 0, s50 = 0, s100 = 0, s200 = 0;
  let e5 = c0, e9 = c0, e12 = c0, e19 = c0, e20 = c0, e21 = c0, e26 = c0, e50 = c0, e100 = c0, e200 = c0;

  let atr10Sum = 0, atr10Val = 0;
  let atr14Sum = 0, atr14Val = 0;
  let stUpper = 0, stLower = 0, stDir = true;

  let gSum = 0, lSum = 0, avgG = 0, avgL = 0;
  let trAdxSum = 0, plusSum = 0, minusSum = 0, trSmooth = 0, plusSmooth = 0, minusSmooth = 0;
  let dxSum = 0, adxSmooth = 0;
  let curDiPlus: number | undefined;
  let curDiMinus: number | undefined;
  let curAdx: number | undefined;

  let obvCur = 0, obvEmaSum = 0, obvEmaVal = 0;
  let macdSigSum = 0, macdSigVal: number | undefined;
  let curMacd: number | undefined;
  let curHist: number | undefined;

  // Tail capture slots [0 = prevIdx, 1 = lastIdx]
  let pEma9 = 0, lEma9 = 0;
  let pEma19 = 0, lEma19 = 0;
  let pEma20 = 0, lEma20 = 0;
  let pEmaFast = 0, lEmaFast = 0;
  let pEmaMid = 0, lEmaMid = 0;
  let pEmaSlow = 0, lEmaSlow = 0;
  let lEma5 = 0, lEma100 = 0;
  let pAtr10 = 0, lAtr10 = 0;
  let pAtr14 = 0, lAtr14 = 0;
  let pStLine: number | undefined, lStLine: number | undefined;
  let pStBull: boolean | undefined, lStBull: boolean | undefined;
  let pRsi: number | undefined, lRsi: number | undefined;
  let pAdx: number | undefined, lAdx: number | undefined;
  let pDiP: number | undefined, lDiP: number | undefined;
  let pDiM: number | undefined, lDiM: number | undefined;
  let pObv = 0, lObv = 0;
  let pObvEma = 0, lObvEma = 0;
  let pMacd: number | undefined, lMacd: number | undefined;
  let pMacdSig: number | undefined, lMacdSig: number | undefined;
  let pMacdHist: number | undefined, lMacdHist: number | undefined;

  // Rolling VWAP & Buyer/Seller VWAP scalar ring buffers matching exact arithmetic
  let hasAnyVol = false;
  for (let i = 0; i < n; i++) {
    if (candles[i].volume > 0) {
      hasAnyVol = true;
      break;
    }
  }
  const vwapRingPv = new Float64Array(CFG.VWAP_LEN);
  const vwapRingV = new Float64Array(CFG.VWAP_LEN);
  let vwapPvSum = 0, vwapVSum = 0;
  const buyRingPv = new Float64Array(CFG.VWAP_LEN);
  const buyRingV = new Float64Array(CFG.VWAP_LEN);
  const sellRingPv = new Float64Array(CFG.VWAP_LEN);
  const sellRingV = new Float64Array(CFG.VWAP_LEN);
  let buyPvSum = 0, buyVSum = 0, sellPvSum = 0, sellVSum = 0;
  let pVwap: number | undefined, lVwap: number | undefined;
  let pBuyerVwap: number | undefined, lBuyerVwap: number | undefined;
  let pSellerVwap: number | undefined, lSellerVwap: number | undefined;
  let pBuyVolPct: number | undefined, lBuyVolPct: number | undefined;

  for (let i = 0; i < n; i++) {
    const bar = candles[i];
    const close = bar.close;
    const high = bar.high;
    const low = bar.low;

    // EMAs
    if (i < 5) { s5 += close; e5 = s5 / (i + 1); } else { e5 = a5 * close + (1 - a5) * e5; }
    if (i < 9) { s9 += close; e9 = s9 / (i + 1); } else { e9 = a9 * close + (1 - a9) * e9; }
    if (i < 12) { s12 += close; e12 = s12 / (i + 1); } else { e12 = a12 * close + (1 - a12) * e12; }
    if (i < 19) { s19 += close; e19 = s19 / (i + 1); } else { e19 = a19 * close + (1 - a19) * e19; }
    if (i < 20) { s20 += close; e20 = s20 / (i + 1); } else { e20 = a20 * close + (1 - a20) * e20; }
    if (i < 21) { s21 += close; e21 = s21 / (i + 1); } else { e21 = a21 * close + (1 - a21) * e21; }
    if (i < 26) { s26 += close; e26 = s26 / (i + 1); } else { e26 = a26 * close + (1 - a26) * e26; }
    if (i < 50) { s50 += close; e50 = s50 / (i + 1); } else { e50 = a50 * close + (1 - a50) * e50; }
    if (i < 100) { s100 += close; e100 = s100 / (i + 1); } else { e100 = a100 * close + (1 - a100) * e100; }
    if (i < 200) { s200 += close; e200 = s200 / (i + 1); } else { e200 = a200 * close + (1 - a200) * e200; }

    // MACD
    if (i >= macdWarmup) {
      const mVal = e12 - e26;
      curMacd = mVal;
      const k = i - macdWarmup;
      if (k < CFG.MACD_SIGNAL) {
        macdSigSum += mVal;
        macdSigVal = macdSigSum / (k + 1);
      } else {
        macdSigVal = aSig9 * mVal + (1 - aSig9) * macdSigVal!;
      }
      curHist = mVal - macdSigVal;
    }

    // ATR 10 & ATR 14 & Supertrend & RSI & ADX & OBV
    let tr: number;
    if (i === 0) {
      tr = high - low;
    } else {
      const prev = candles[i - 1];
      tr = Math.max(high - low, Math.abs(high - prev.close), Math.abs(low - prev.close));

      // RSI 14 (startIdx = 1)
      const diff = close - prev.close;
      const g = diff > 0 ? diff : 0;
      const l = diff > 0 ? 0 : -diff;
      if (i <= CFG.RSI_LEN) {
        gSum += g; lSum += l;
        avgG = gSum / i; avgL = lSum / i;
      } else {
        avgG = w14 * g + (1 - w14) * avgG;
        avgL = w14 * l + (1 - w14) * avgL;
      }
      // Mirrors calculateRSI: no RSI until a full Wilder window (index >= RSI_LEN) exists.
      if (i >= CFG.RSI_LEN) {
        const rVal = avgL === 0 ? (avgG > 0 ? 100 : 50) : 100 - 100 / (1 + avgG / avgL);
        if (i >= rsiStartCapture) rsiTailSeries[i] = rVal;
        if (i === prevIdx) pRsi = rVal;
        if (i === lastIdx) lRsi = rVal;
      }

      // ADX 14
      const upMove = high - prev.high;
      const downMove = prev.low - low;
      const dmp = upMove > downMove && upMove > 0 ? upMove : 0;
      const dmm = downMove > upMove && downMove > 0 ? downMove : 0;
      if (i <= CFG.ADX_LEN) {
        trAdxSum += tr; plusSum += dmp; minusSum += dmm;
        trSmooth = trAdxSum / i; plusSmooth = plusSum / i; minusSmooth = minusSum / i;
      } else {
        trSmooth = w14 * tr + (1 - w14) * trSmooth;
        plusSmooth = w14 * dmp + (1 - w14) * plusSmooth;
        minusSmooth = w14 * dmm + (1 - w14) * minusSmooth;
      }
      let dxVal = 0;
      if (trSmooth > 0) {
        const dp = (plusSmooth / trSmooth) * 100;
        const dm = (minusSmooth / trSmooth) * 100;
        curDiPlus = dp;
        curDiMinus = dm;
        const dmSum = dp + dm;
        dxVal = dmSum > 0 ? (Math.abs(dp - dm) / dmSum) * 100 : 0;
      }
      if (i >= adxStart) {
        const cnt2 = i - adxStart + 1;
        if (cnt2 <= CFG.ADX_LEN) {
          dxSum += dxVal;
          adxSmooth = dxSum / cnt2;
        } else {
          adxSmooth = w14 * dxVal + (1 - w14) * adxSmooth;
        }
        curAdx = adxSmooth;
      }

      // OBV
      if (close > prev.close) obvCur += bar.volume;
      else if (close < prev.close) obvCur -= bar.volume;
    }

    // OBV EMA(20)
    if (i < 20) {
      obvEmaSum += obvCur;
      obvEmaVal = obvEmaSum / (i + 1);
    } else {
      obvEmaVal = a20 * obvCur + (1 - a20) * obvEmaVal;
    }

    // ATR 10 & ATR 14
    const count = i + 1;
    if (count <= 10) { atr10Sum += tr; atr10Val = atr10Sum / count; } else { atr10Val = w10 * tr + (1 - w10) * atr10Val; }
    if (count <= 14) { atr14Sum += tr; atr14Val = atr14Sum / count; } else { atr14Val = w14 * tr + (1 - w14) * atr14Val; }

    // Supertrend (10, 3.0)
    const hl2 = (high + low) / 2;
    const basicUpper = hl2 + 3.0 * atr10Val;
    const basicLower = hl2 - 3.0 * atr10Val;
    if (i === 0) {
      stUpper = basicUpper;
      stLower = basicLower;
      stDir = close >= hl2;
    } else {
      const prevClose = candles[i - 1].close;
      stUpper = basicUpper < stUpper || prevClose > stUpper ? basicUpper : stUpper;
      stLower = basicLower > stLower || prevClose < stLower ? basicLower : stLower;
      stDir = stDir ? close >= stLower : close > stUpper;
    }

    // Rolling VWAP & Buyer/Seller VWAP
    const typical = (high + low + close) / 3;
    const vwapVol = hasAnyVol ? Math.max(0, bar.volume) : 1;
    const pv = typical * vwapVol;
    const rangeBar = high - low;
    const prevClVwap = i > 0 ? candles[i - 1].close : bar.open;
    const buyFrac =
      rangeBar > 1e-8
        ? Math.max(0.05, Math.min(0.95, (close - low) / rangeBar))
        : close >= prevClVwap
        ? 0.65
        : 0.35;
    const bv = vwapVol * buyFrac;
    const sv = vwapVol * (1 - buyFrac);
    const bpv = typical * bv;
    const spv = typical * sv;
    const slot = i % CFG.VWAP_LEN;
    if (i >= CFG.VWAP_LEN) {
      vwapPvSum -= vwapRingPv[slot];
      vwapVSum -= vwapRingV[slot];
      buyPvSum -= buyRingPv[slot];
      buyVSum -= buyRingV[slot];
      sellPvSum -= sellRingPv[slot];
      sellVSum -= sellRingV[slot];
    }
    vwapRingPv[slot] = pv;
    vwapRingV[slot] = vwapVol;
    vwapPvSum += pv;
    vwapVSum += vwapVol;
    buyRingPv[slot] = bpv;
    buyRingV[slot] = bv;
    sellRingPv[slot] = spv;
    sellRingV[slot] = sv;
    buyPvSum += bpv;
    buyVSum += bv;
    sellPvSum += spv;
    sellVSum += sv;
    const curVwap = vwapVSum > 0 ? vwapPvSum / vwapVSum : close;
    const curBuyerVwap = buyVSum > 0 ? buyPvSum / buyVSum : close;
    const curSellerVwap = sellVSum > 0 ? sellPvSum / sellVSum : close;
    const bsTotV = buyVSum + sellVSum;
    const curBuyVolPct = bsTotV > 0 ? Number(((buyVSum / bsTotV) * 100).toFixed(1)) : 50;

    if (i === prevIdx) {
      pEma9 = e9; pEma19 = e19; pEma20 = e20; pEmaFast = e21; pEmaMid = e50; pEmaSlow = e200;
      pAtr10 = atr10Val; pAtr14 = atr14Val;
      pStBull = stDir; pStLine = stDir ? stLower : stUpper;
      pAdx = curAdx; pDiP = curDiPlus; pDiM = curDiMinus;
      pObv = obvCur; pObvEma = obvEmaVal;
      pMacd = curMacd; pMacdSig = macdSigVal; pMacdHist = curHist;
      pVwap = curVwap; pBuyerVwap = curBuyerVwap; pSellerVwap = curSellerVwap; pBuyVolPct = curBuyVolPct;
    } else if (i === lastIdx) {
      lEma5 = e5; lEma9 = e9; lEma19 = e19; lEma20 = e20; lEmaFast = e21; lEmaMid = e50; lEma100 = e100; lEmaSlow = e200;
      lAtr10 = atr10Val; lAtr14 = atr14Val;
      lStBull = stDir; lStLine = stDir ? stLower : stUpper;
      lAdx = curAdx; lDiP = curDiPlus; lDiM = curDiMinus;
      lObv = obvCur; lObvEma = obvEmaVal;
      lMacd = curMacd; lMacdSig = macdSigVal; lMacdHist = curHist;
      lVwap = curVwap; lBuyerVwap = curBuyerVwap; lSellerVwap = curSellerVwap; lBuyVolPct = curBuyVolPct;
    }
  }

  // Tail StochRSI for [prevIdx, lastIdx]
  const calcStochTail = (targetIdx: number): { k: number | undefined; d: number | undefined } => {
    const rawKAt = (j: number): number | undefined => {
      if (j < 0 || rsiTailSeries[j] === undefined) return undefined;
      const start = Math.max(0, j - 13);
      let minR = Infinity, maxR = -Infinity, cnt = 0;
      for (let m = start; m <= j; m++) {
        const val = rsiTailSeries[m];
        if (val !== undefined) {
          if (val < minR) minR = val;
          if (val > maxR) maxR = val;
          cnt++;
        }
      }
      if (cnt < 14) return undefined;
      const span = maxR - minR;
      return span > 1e-6 ? ((rsiTailSeries[j]! - minR) / span) * 100 : 50;
    };
    const kSmoothAt = (j: number): number | undefined => {
      if (rawKAt(j) === undefined) return undefined;
      let sum = 0, cnt = 0;
      for (let m = Math.max(0, j - 2); m <= j; m++) {
        const rk = rawKAt(m);
        if (rk !== undefined) { sum += rk; cnt++; }
      }
      return cnt >= 3 ? sum / cnt : undefined;
    };
    const kVal = kSmoothAt(targetIdx);
    if (kVal === undefined) return { k: undefined, d: undefined };
    let dSum = 0, dCnt = 0;
    for (let m = Math.max(0, targetIdx - 2); m <= targetIdx; m++) {
      const ks = m === targetIdx ? kVal : kSmoothAt(m);
      if (ks !== undefined) { dSum += ks; dCnt++; }
    }
    return { k: kVal, d: dCnt >= 3 ? dSum / dCnt : undefined };
  };
  const pStoch = calcStochTail(prevIdx);
  const lStoch = calcStochTail(lastIdx);

  // Tail ROC(10) & Accel
  const calcRocAt = (idx: number): number | undefined =>
    idx >= 10 && candles[idx - 10].close > 0
      ? ((candles[idx].close - candles[idx - 10].close) / candles[idx - 10].close) * 100
      : undefined;
  const calcAccelAt = (idx: number, rocVal: number | undefined): number | undefined => {
    if (rocVal === undefined || idx < 13) return undefined;
    const prevR = calcRocAt(idx - 3);
    return prevR !== undefined ? rocVal - prevR : undefined;
  };
  const pRoc = calcRocAt(prevIdx);
  const lRoc = calcRocAt(lastIdx);
  const pAccel = calcAccelAt(prevIdx, pRoc);
  const lAccel = calcAccelAt(lastIdx, lRoc);

  // Tail Bollinger (exact two-pass for squeeze window [prevIdx - 59 .. lastIdx]) + Keltner + TTM Squeeze
  const bbLen = CFG.BB_LEN;
  const bbMult = CFG.BB_MULT;
  const bwStart = Math.max(bbLen - 1, prevIdx - 59);
  const bwTail = new Float64Array(n - bwStart);
  let pBbU: number | undefined, pBbM: number | undefined, pBbL: number | undefined, pBbZ: number | undefined;
  let lBbU: number | undefined, lBbM: number | undefined, lBbL: number | undefined, lBbZ: number | undefined;

  for (let i = bwStart; i < n; i++) {
    let wSum = 0;
    for (let k = i - bbLen + 1; k <= i; k++) wSum += candles[k].close;
    const mean = wSum / bbLen;
    let sqDiff = 0;
    for (let k = i - bbLen + 1; k <= i; k++) {
      const d = candles[k].close - mean;
      sqDiff += d * d;
    }
    const std = Math.sqrt(sqDiff / bbLen);
    const up = mean + bbMult * std;
    const lo = mean - bbMult * std;
    bwTail[i - bwStart] = mean > 0 ? (up - lo) / mean : 0;
    if (i === prevIdx) {
      pBbU = up; pBbM = mean; pBbL = lo; pBbZ = std > 0 ? (candles[i].close - mean) / std : 0;
    } else if (i === lastIdx) {
      lBbU = up; lBbM = mean; lBbL = lo; lBbZ = std > 0 ? (candles[i].close - mean) / std : 0;
    }
  }
  const calcBbSqueezeAt = (i: number): boolean => {
    const startBw = Math.max(bbLen - 1, i - 59);
    const bwLen = i - startBw + 1;
    if (bwLen < 15) return false;
    const targetIdx = Math.floor(bwLen * 0.25);
    const curBw = bwTail[i - bwStart];
    let cntLess = 0;
    for (let k = startBw; k <= i; k++) {
      if (bwTail[k - bwStart] < curBw) cntLess++;
    }
    return cntLess <= targetIdx;
  };

  const pKcU = pEma20 + 1.5 * pAtr10, pKcM = pEma20, pKcL = pEma20 - 1.5 * pAtr10;
  const lKcU = lEma20 + 1.5 * lAtr10, lKcM = lEma20, lKcL = lEma20 - 1.5 * lAtr10;
  const pTtmSq =
    (pBbU !== undefined && pBbL !== undefined && pBbU < pKcU && pBbL > pKcL) || calcBbSqueezeAt(prevIdx);
  const lTtmSq =
    (lBbU !== undefined && lBbL !== undefined && lBbU < lKcU && lBbL > lKcL) || calcBbSqueezeAt(lastIdx);

  // Tail Donchian(20) for [prevIdx - 1, prevIdx, lastIdx]
  const calcDonAt = (i: number): { u: number | undefined; m: number | undefined; l: number | undefined } => {
    if (i < CFG.DONCHIAN_N - 1) return { u: undefined, m: undefined, l: undefined };
    let hi = -Infinity, lo = Infinity;
    for (let k = i - CFG.DONCHIAN_N + 1; k <= i; k++) {
      if (candles[k].high > hi) hi = candles[k].high;
      if (candles[k].low < lo) lo = candles[k].low;
    }
    return { u: hi, m: (hi + lo) / 2, l: lo };
  };
  const prevDonPrior = calcDonAt(prevIdx - 1);
  const pDon = calcDonAt(prevIdx);
  const lDon = calcDonAt(lastIdx);
  const pBrkUp = prevIdx >= CFG.BREAKOUT_N && prevDonPrior.u !== undefined && prevDonPrior.l !== undefined && candles[prevIdx].close > prevDonPrior.u;
  const pBrkDn = prevIdx >= CFG.BREAKOUT_N && prevDonPrior.u !== undefined && prevDonPrior.l !== undefined && candles[prevIdx].close < prevDonPrior.l;
  const lBrkUp = lastIdx >= CFG.BREAKOUT_N && pDon.u !== undefined && pDon.l !== undefined && candles[lastIdx].close > pDon.u;
  const lBrkDn = lastIdx >= CFG.BREAKOUT_N && pDon.u !== undefined && pDon.l !== undefined && candles[lastIdx].close < pDon.l;

  const pVol = computeTailVolAt(candles, prevIdx);
  const lVol = computeTailVolAt(candles, lastIdx);
  const lastPattern = detectCandlestickPatternAt(candles, lastIdx);
  const histVolLast = computeLastHistVolFromCandles(candles, 20, timeframe);

  const pb = candles[prevIdx];
  const lb = candles[lastIdx];

  const prev52 = compute52wAndMomentumAt(candles, prevIdx);
  const last52 = compute52wAndMomentumAt(candles, lastIdx);

  const prevRow: IndicatorRow = {
    time: pb.time,
    open: pb.open,
    high: pb.high,
    low: pb.low,
    close: pb.close,
    volume: pb.volume,
    ema5: undefined,
    ema9: pEma9,
    ema19: pEma19,
    ema20: pEma20,
    emaFast: pEmaFast,
    emaMid: pEmaMid,
    ema100: undefined,
    emaSlow: pEmaSlow,
    sma20: undefined,
    sma50: undefined,
    sma100: undefined,
    sma200: undefined,
    supertrend: pStLine,
    supertrendBull: pStBull,
    vwap: pVwap,
    buyerVwap: pBuyerVwap,
    sellerVwap: pSellerVwap,
    buyVolPct: pBuyVolPct,
    rsi: pRsi,
    stochRsiK: pStoch.k,
    stochRsiD: pStoch.d,
    roc10: pRoc,
    momAccel: pAccel,
    atr: pAtr14,
    adx: pAdx,
    diPlus: pDiP,
    diMinus: pDiM,
    bbUpper: pBbU,
    bbMid: pBbM,
    bbLower: pBbL,
    bbZ: pBbZ,
    keltnerUpper: pKcU,
    keltnerMid: pKcM,
    keltnerLower: pKcL,
    ttmSqueeze: pTtmSq,
    histVol: undefined,
    obv: pObv,
    obvEma: pObvEma,
    macd: pMacd,
    macdSig: pMacdSig,
    macdHist: pMacdHist,
    donU: pDon.u,
    donM: pDon.m,
    donL: pDon.l,
    brkUp: pBrkUp,
    brkDn: pBrkDn,
    volMa: pVol.volMa,
    volSpike: pVol.volSpike,
    relVol: pVol.relVol,
    distanceFrom52wHigh: prev52.distanceFrom52wHigh,
    momentum12_1: prev52.momentum12_1,
    patterns: EMPTY_PATTERN,
  };

  const lastRow: IndicatorRow = {
    time: lb.time,
    open: lb.open,
    high: lb.high,
    low: lb.low,
    close: lb.close,
    volume: lb.volume,
    ema5: lEma5,
    ema9: lEma9,
    ema19: lEma19,
    ema20: lEma20,
    emaFast: lEmaFast,
    emaMid: lEmaMid,
    ema100: lEma100,
    emaSlow: lEmaSlow,
    sma20: computeLastSMAFromCandles(candles, 20),
    sma50: computeLastSMAFromCandles(candles, 50),
    sma100: computeLastSMAFromCandles(candles, 100),
    sma200: computeLastSMAFromCandles(candles, 200),
    supertrend: lStLine,
    supertrendBull: lStBull,
    vwap: lVwap,
    buyerVwap: lBuyerVwap,
    sellerVwap: lSellerVwap,
    buyVolPct: lBuyVolPct,
    rsi: lRsi,
    stochRsiK: lStoch.k,
    stochRsiD: lStoch.d,
    roc10: lRoc,
    momAccel: lAccel,
    atr: lAtr14,
    adx: lAdx,
    diPlus: lDiP,
    diMinus: lDiM,
    bbUpper: lBbU,
    bbMid: lBbM,
    bbLower: lBbL,
    bbZ: lBbZ,
    keltnerUpper: lKcU,
    keltnerMid: lKcM,
    keltnerLower: lKcL,
    ttmSqueeze: lTtmSq,
    histVol: histVolLast,
    obv: lObv,
    obvEma: lObvEma,
    macd: lMacd,
    macdSig: lMacdSig,
    macdHist: lMacdHist,
    donU: lDon.u,
    donM: lDon.m,
    donL: lDon.l,
    brkUp: lBrkUp,
    brkDn: lBrkDn,
    volMa: lVol.volMa,
    volSpike: lVol.volSpike,
    relVol: lVol.relVol,
    distanceFrom52wHigh: last52.distanceFrom52wHigh,
    momentum12_1: last52.momentum12_1,
    patterns: lastPattern,
  };

  return { lastRow, prevRow, rsiTailSeries };
}

function passesCachedFullEvaluationGates(
  ev: EvaluationResult,
  wantedCalls: Set<SignalType> | undefined,
  minConfidence: number,
  minWinRate: number,
  minAbsScore: number,
  targetProfitPct: number,
  maxRiskPct: number
): boolean {
  if (wantedCalls && !wantedCalls.has(ev.signal)) return false;
  return passesPrecisionFilter(ev, {
    minConfidence,
    minWinRate,
    minAbsScore,
    precisionMode: 'standard',
    targetProfitPct,
    maxRiskPct,
  });
}

function wouldFailCachedPreGate(
  g: ScreenerPreGateCacheRecord,
  market: MarketType,
  wantedCalls: Set<SignalType> | undefined,
  minWinRate: number,
  minAbsScore: number,
  targetProfitPct: number,
  maxRiskPct: number
): boolean {
  void market;
  void minAbsScore;
  if (wantedCalls) {
    if (g.reachableSignalsMask !== undefined) {
      let wantedMask = 0;
      if (wantedCalls.has('STRONG BUY')) wantedMask |= 1;
      if (wantedCalls.has('BUY / BULLISH BIAS')) wantedMask |= 2;
      if (wantedCalls.has('STRONG SELL')) wantedMask |= 4;
      if (wantedCalls.has('SELL / BEARISH BIAS')) wantedMask |= 8;
      if (wantedCalls.has('NEUTRAL / WAIT')) wantedMask |= 16;
      if ((wantedMask & g.reachableSignalsMask) === 0) return true;
    } else if (!wantedCalls.has('NEUTRAL / WAIT')) {
      const canMatchWanted =
        wantedCalls.has(g.preSignal) ||
        (g.preSignal === 'STRONG BUY' && wantedCalls.has('BUY / BULLISH BIAS')) ||
        (g.preSignal === 'STRONG SELL' && wantedCalls.has('SELL / BEARISH BIAS'));
      if (!canMatchWanted) return true;
    } else if (wantedCalls.size === 1 && g.preSignal !== 'NEUTRAL / WAIT') {
      return true;
    }
  }
  if (targetProfitPct > 0 && g.bestTargetPct !== null && g.bestTargetPct < targetProfitPct) return true;
  if (
    maxRiskPct > 0 &&
    g.initialSlPct !== undefined &&
    (g.initialSlPct === null || !Number.isFinite(g.initialSlPct) || g.initialSlPct <= 0 || g.initialSlPct > maxRiskPct)
  ) {
    return true;
  }
  void minWinRate;
  return false;
}

export function computeSignalComparisonTally(params: {
  row: IndicatorRow;
  prevRow: IndicatorRow;
  price: number;
  htfBias: HTFBias;
  hasRealVolume: boolean;
  marketStructure?: MarketStructureAnalysis;
  mlMetrics?: MLPredictionMetrics;
  divergence?: 'bullish' | 'bearish' | 'none';
}): SignalComparisonTally {
  const { row, price, htfBias, hasRealVolume, marketStructure, mlMetrics, divergence } = params;
  const bullishSignals: string[] = [];
  const bearishSignals: string[] = [];
  const neutralSignals: string[] = [];

  // 1. EMA Stack (EMA9 / EMA21 / EMA50)
  const e9 = row.ema9 ?? row.emaFast;
  const e21 = row.emaFast;
  const e50 = row.emaMid;
  if (e9 !== undefined && e21 !== undefined) {
    if (price > e21 && e9 >= e21 && (e50 === undefined || e21 >= e50 * 0.992 || price > e50)) {
      bullishSignals.push('EMA 9/21/50 Stack');
    } else if (price < e21 && e9 <= e21 && (e50 === undefined || e21 <= e50 * 1.008 || price < e50)) {
      bearishSignals.push('EMA 9/21/50 Stack');
    } else {
      neutralSignals.push('EMA 9/21/50 Mixed');
    }
  }

  // 2. Macro EMA 200 Trend
  if (row.emaSlow !== undefined && row.emaSlow > 0) {
    if (price > row.emaSlow) bullishSignals.push('Above EMA200');
    else if (price < row.emaSlow) bearishSignals.push('Below EMA200');
    else neutralSignals.push('At EMA200');
  }

  // 3. Supertrend (10, 3.0)
  if (row.supertrendBull === true) bullishSignals.push('Supertrend');
  else if (row.supertrendBull === false) bearishSignals.push('Supertrend');

  // 4. Rolling VWAP
  if (row.vwap !== undefined && row.vwap > 0) {
    if (price > row.vwap * 1.0001) bullishSignals.push('Above VWAP');
    else if (price < row.vwap * 0.9999) bearishSignals.push('Below VWAP');
    else neutralSignals.push('At VWAP');
  }

  // 5. ADX Directional Spread (+DI vs -DI)
  const adx = row.adx ?? 20;
  const diP = row.diPlus ?? 20;
  const diM = row.diMinus ?? 20;
  if (adx >= 10 && diP > diM + 0.8) bullishSignals.push(`ADX +DI (${diP.toFixed(0)} vs ${diM.toFixed(0)})`);
  else if (adx >= 10 && diM > diP + 0.8) bearishSignals.push(`ADX -DI (${diM.toFixed(0)} vs ${diP.toFixed(0)})`);
  else neutralSignals.push('ADX Trend Neutral');

  // 6. MACD Signal & Histogram
  if (row.macd !== undefined && row.macdSig !== undefined) {
    const hist = row.macdHist ?? row.macd - row.macdSig;
    if (row.macd > row.macdSig && hist >= 0) bullishSignals.push('MACD Crossover');
    else if (row.macd < row.macdSig && hist <= 0) bearishSignals.push('MACD Crossover');
    else if (row.macd > row.macdSig) bullishSignals.push('MACD Above Signal');
    else if (row.macd < row.macdSig) bearishSignals.push('MACD Below Signal');
    else neutralSignals.push('MACD Flat');
  }

  // 7. RSI Momentum, Overbought/Oversold Extremes & Divergence
  const rsi = row.rsi ?? 50;
  if (divergence === 'bullish') bullishSignals.push(`RSI ${rsi.toFixed(0)} Bull Div`);
  else if (divergence === 'bearish') bearishSignals.push(`RSI ${rsi.toFixed(0)} Bear Div`);
  else if (rsi <= 32) bullishSignals.push(`RSI ${rsi.toFixed(0)} Oversold`);
  else if (rsi < 38) neutralSignals.push(`RSI ${rsi.toFixed(0)} Oversold Watch`);
  else if (rsi >= 70) bearishSignals.push(`RSI ${rsi.toFixed(0)} Overbought`);
  else if (rsi >= 67) neutralSignals.push(`RSI ${rsi.toFixed(0)} Overbought Watch`);
  else if (rsi >= 51) bullishSignals.push(`RSI ${rsi.toFixed(0)}`);
  else if (rsi <= 49) bearishSignals.push(`RSI ${rsi.toFixed(0)}`);
  else neutralSignals.push(`RSI ${rsi.toFixed(0)}`);

  // 8. 10-Bar Price Momentum (ROC10)
  const roc10 = row.roc10 ?? 0;
  if (roc10 > 0.15) bullishSignals.push(`ROC10 +${roc10.toFixed(1)}%`);
  else if (roc10 < -0.15) bearishSignals.push(`ROC10 ${roc10.toFixed(1)}%`);
  else neutralSignals.push('ROC10 Flat');

  // 9. Volume Flow & Orderflow (OBV + Buyer/Seller Vol)
  if (hasRealVolume) {
    let vScore = 0;
    if (row.obv !== undefined && row.obvEma !== undefined) {
      if (row.obv > row.obvEma) vScore++;
      else if (row.obv < row.obvEma) vScore--;
    }
    if (row.buyVolPct !== undefined) {
      if (row.buyVolPct >= 51.5) vScore++;
      else if (row.buyVolPct <= 48.5) vScore--;
    }
    if (vScore > 0) bullishSignals.push('OBV & Volume Flow');
    else if (vScore < 0) bearishSignals.push('OBV & Volume Flow');
    else neutralSignals.push('Volume Flow Balanced');
  }

  // 10. Market Structure & Donchian Breakout (BOS / ChoCH / Swing HH-HL / Donchian)
  let sVote = 0;
  if (marketStructure) {
    if (marketStructure.swingTrend === 'BULLISH_HH_HL') sVote++;
    else if (marketStructure.swingTrend === 'BEARISH_LH_LL') sVote--;
    if (marketStructure.bos === 'BULLISH') sVote++;
    else if (marketStructure.bos === 'BEARISH') sVote--;
    if (marketStructure.choch === 'BULLISH') sVote++;
    else if (marketStructure.choch === 'BEARISH') sVote--;
    if (marketStructure.inDemandZone) sVote++;
    if (marketStructure.inSupplyZone) sVote--;
  }
  if (row.brkUp) sVote++;
  else if (row.brkDn) sVote--;
  else if (row.donM !== undefined) {
    if (price > row.donM && (e21 === undefined || price > e21)) sVote++;
    else if (price < row.donM && (e21 === undefined || price < e21)) sVote--;
  }
  if (sVote > 0) bullishSignals.push('Structure & Breakout');
  else if (sVote < 0) bearishSignals.push('Structure & Breakdown');
  else neutralSignals.push('Structure Neutral');

  // 11. Higher-Timeframe (MTF) Bias
  if (htfBias === 'BULLISH') bullishSignals.push('Higher-Timeframe MTF');
  else if (htfBias === 'BEARISH') bearishSignals.push('Higher-Timeframe MTF');
  else neutralSignals.push('Higher-Timeframe Neutral');

  // 12. Walk-Forward ML Ensemble Vote (withhold directional vote when OOS accuracy sits near random)
  if (mlMetrics) {
    const mlTrustworthy =
      !mlMetrics.enabled ||
      mlMetrics.oosSamples === undefined ||
      mlMetrics.oosSamples < 15 ||
      mlMetrics.oosAccuracy === undefined ||
      mlMetrics.oosAccuracy >= 52;
    if (!mlTrustworthy) {
      neutralSignals.push(`ML Ensemble Neutral (${mlMetrics.oosAccuracy}% OOS)`);
    } else if (mlMetrics.mlBuyProb > mlMetrics.mlSellProb + 1.5) {
      bullishSignals.push(`ML Ensemble (${mlMetrics.mlBuyProb}%)`);
    } else if (mlMetrics.mlSellProb > mlMetrics.mlBuyProb + 1.5) {
      bearishSignals.push(`ML Ensemble (${mlMetrics.mlSellProb}%)`);
    } else {
      neutralSignals.push('ML Ensemble Neutral');
    }
  }

  const bullishCount = bullishSignals.length;
  const bearishCount = bearishSignals.length;
  const neutralCount = neutralSignals.length;
  const winner: SignalComparisonTally['winner'] =
    bullishCount > bearishCount ? 'BULLISH' : bearishCount > bullishCount ? 'BEARISH' : 'TIE';

  return {
    bullishCount,
    bearishCount,
    neutralCount,
    totalSignals: bullishCount + bearishCount + neutralCount,
    bullishSignals,
    bearishSignals,
    neutralSignals,
    winner,
  };
}

/**
 * Shared Institutional Quantitative Pipeline guaranteeing 100% mathematical parity between
 * single-ticker Analysis (`evaluateMarketData`) and Whole-Market Screener (`evaluateForScreener`).
 */
function runEvaluationPipeline(
  rawCandles: OHLCV[],
  symbol: string,
  market: MarketType,
  timeframe: Timeframe,
  dataSource: 'live' | 'simulated',
  tradeStyle: TradeStyle,
  externalMtfFeeds?: Partial<Record<Timeframe, OHLCV[]>>,
  fastGates?: ScreenerFastGateOptions,
  nowMs?: number,
  alphaOptions?: EvaluationAlphaOptions
): EvaluationResult | null {
  const isScreener = Boolean(fastGates);
  const wantedCalls = fastGates?.wantedCalls;
  const minConfidence = fastGates?.minConfidence ?? 0;
  const minWinRate = fastGates?.minWinRate ?? 0;
  const minAbsScore = fastGates?.minAbsScore ?? 2;
  const targetProfitPct = fastGates?.targetProfitPct ?? 0;
  const maxRiskPct = fastGates?.maxRiskPct ?? 0;
  const effectiveHoldDays =
    typeof alphaOptions?.holdDays === 'number' && Number.isFinite(alphaOptions.holdDays)
      ? Math.max(0, Math.min(365, Math.round(alphaOptions.holdDays)))
      : resolveDefaultHoldDays(timeframe);
  const effectiveNowMs = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const flags: AlphaFeatureFlags = { ...FEATURE_FLAGS, ...alphaOptions?.featureFlags };
  const spyCandles = alphaOptions?.benchmarkContext?.spyCandles;
  const vixCandles = alphaOptions?.benchmarkContext?.vixCandles;

  // Fast lossless Screener cache lookup before any validation/indicator work
  let screenerCacheKey: string | undefined;
  let cachedEntry: ScreenerEvalCacheEntry | undefined;
  if (isScreener && rawCandles.length >= 30) {
    const rawFirst = rawCandles[0];
    const rawLast = rawCandles[rawCandles.length - 1];
    const spyTag =
      market === 'stocks' && spyCandles && spyCandles.length > 0
        ? `spy${spyCandles.length}:${spyCandles[spyCandles.length - 1].time}`
        : 'nospy';
    const vixTag =
      market === 'stocks' && vixCandles && vixCandles.length > 0
        ? `vix${vixCandles.length}:${vixCandles[vixCandles.length - 1].time}`
        : 'novix';
    const flagTag = `${flags.enableRelativeStrength ? 1 : 0}${flags.enableMarketRegimeGate ? 1 : 0}${flags.enable52wAndMomentum12_1 ? 1 : 0}`;
    screenerCacheKey = `${symbol}:${market}:${timeframe}:${tradeStyle}:h${effectiveHoldDays}:${typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : 'live'}:${spyTag}:${vixTag}:${flagTag}`;
    const hit = screenerEvalCache.get(screenerCacheKey);
    if (
      hit &&
      Date.now() - hit.timestamp < SCREENER_EVAL_CACHE_TTL_MS &&
      hit.len === rawCandles.length &&
      hit.firstTime === rawFirst.time &&
      hit.lastTime === rawLast.time &&
      hit.lastClose === rawLast.close &&
      hit.lastVolume === rawLast.volume
    ) {
      const quickValidated = validateAndCleanCandles(rawCandles, timeframe, market, effectiveNowMs);
      if (quickValidated.report.isFormingBar === hit.isFormingBar) {
        if (hit.evaluation) {
          return passesCachedFullEvaluationGates(
            hit.evaluation,
            wantedCalls,
            minConfidence,
            minWinRate,
            minAbsScore,
            targetProfitPct,
            maxRiskPct
          )
            ? hit.evaluation
            : null;
        }
        if (
          hit.preGate &&
          wouldFailCachedPreGate(
            hit.preGate,
            market,
            wantedCalls,
            minWinRate,
            minAbsScore,
            targetProfitPct,
            maxRiskPct
          )
        ) {
          return null;
        }
        cachedEntry = hit;
      }
    }
  }

  const validated = validateAndCleanCandles(rawCandles, timeframe, market, effectiveNowMs);
  const candles = validated.candles;
  if (candles.length < 30) {
    return null;
  }

  const n = candles.length;
  const lastIdx = n - 1;
  const prevIdx = Math.max(0, lastIdx - 1);
  const lastBar = candles[lastIdx];
  const price = lastBar.close;
  const hasRealVolume = validated.report.hasRealVolume;

  const barsPerDay =
    timeframe === '1d'
      ? 1
      : timeframe === '4h'
      ? 2
      : timeframe === '1h'
      ? 6.5
      : timeframe === '30m'
      ? 13
      : timeframe === '15m'
      ? 26
      : timeframe === '5m'
      ? 78
      : 390;

  // In Screener mode, pre-check tail volume cheaply before full indicator pass
  let screenerVolMaLast: number | undefined;
  if (isScreener) {
    screenerVolMaLast = computeTailVolAt(candles, lastIdx).volMa;
  }

  // Lazy full-series state (materialized up-front in full Analyzer mode, deferred until survivor in Screener mode)
  let indicatorRows: IndicatorRow[] = new Array(n);
  let emaFastSeries: (number | undefined)[] = [];
  let emaMidSeries: (number | undefined)[] = [];
  let emaSlowSeries: (number | undefined)[] = [];
  let rsiSeries: (number | undefined)[] = [];
  let atrSeries: (number | undefined)[] = [];
  let adxSeries: (number | undefined)[] = [];
  let diPlusSeries: (number | undefined)[] = [];
  let diMinusSeries: (number | undefined)[] = [];
  let macdLine: (number | undefined)[] = [];
  let signalLine: (number | undefined)[] = [];
  let obv: number[] = [];
  let obvEma: (number | undefined)[] = [];
  let vwapSeries: (number | undefined)[] = [];
  let supertrendBullSeries: (boolean | undefined)[] = [];
  let fullSeriesMaterialized = false;

  const buildFullSeriesAndRows = (precomputedVolMa?: number) => {
    if (fullSeriesMaterialized) return;
    fullSeriesMaterialized = true;

    const volMa: (number | undefined)[] = new Array(n).fill(undefined);
    const volSpike: boolean[] = new Array(n).fill(false);
    const relVolArr: number[] = new Array(n).fill(1);
    let vSum = 0;
    for (let i = 0; i < n; i++) {
      vSum += candles[i].volume;
      if (i >= CFG.VOL_MA_LEN) vSum -= candles[i - CFG.VOL_MA_LEN].volume;
      if (i >= CFG.VOL_MA_LEN - 1) {
        const ma = vSum / CFG.VOL_MA_LEN;
        volMa[i] = ma;
        if (ma > 0) {
          const rv = candles[i].volume / ma;
          relVolArr[i] = rv;
          if (rv > 1.5) volSpike[i] = true;
        }
      }
    }
    void precomputedVolMa;

    const closes = new Array<number>(n);
    for (let i = 0; i < n; i++) closes[i] = candles[i].close;

    const ema5Last = isScreener ? computeLastEMA(closes, 5) : undefined;
    const ema5Series = isScreener ? null : calculateEMA(closes, 5);
    const ema9Series = calculateEMA(closes, 9);
    const ema19Series = calculateEMA(closes, 19);
    const ema20Series = calculateEMA(closes, 20);
    emaFastSeries = calculateEMA(closes, CFG.EMA_FAST);
    emaMidSeries = calculateEMA(closes, CFG.EMA_MID);
    const ema100Last = isScreener ? computeLastEMA(closes, 100) : undefined;
    const ema100Series = isScreener ? null : calculateEMA(closes, 100);
    emaSlowSeries = calculateEMA(closes, CFG.EMA_SLOW);

    const sma20Last = isScreener ? computeLastSMA(closes, 20) : undefined;
    const sma50Last = isScreener ? computeLastSMA(closes, 50) : undefined;
    const sma100Last = isScreener ? computeLastSMA(closes, 100) : undefined;
    const sma200Series = calculateSMA(closes, 200);
    const sma20Series = isScreener ? null : calculateSMA(closes, 20);
    const sma50Series = isScreener ? null : calculateSMA(closes, 50);
    const sma100Series = isScreener ? null : calculateSMA(closes, 100);

    const atr10Series = calculateATR(candles, 10);
    atrSeries = calculateATR(candles, 14);
    const st = calculateSupertrend(candles, 10, 3.0, atr10Series);
    const supertrendSeries = st.line;
    supertrendBullSeries = st.isBull;
    vwapSeries = calculateRollingVWAP(candles, CFG.VWAP_LEN);
    const bsVwap = calculateBuyerSellerVWAP(candles, CFG.VWAP_LEN);
    rsiSeries = calculateRSI(closes, CFG.RSI_LEN);
    const stoch = calculateStochRSI(rsiSeries, 14, 3, 3);
    const stochRsiK = stoch.k;
    const stochRsiD = stoch.d;
    const roc = calculateROC(closes, 10);
    const roc10Series = roc.roc;
    const momAccelSeries = roc.accel;
    const adxAll = calculateADX(candles, CFG.ADX_LEN);
    adxSeries = adxAll.adx;
    diPlusSeries = adxAll.diPlus;
    diMinusSeries = adxAll.diMinus;
    const bb = calculateBollinger(closes);
    const kc = calculateKeltner(candles, ema20Series, atr10Series, 1.5);
    const histVolLast = isScreener ? computeLastHistoricalVolatility(closes, 20, timeframe) : undefined;
    const histVolSeries = isScreener ? null : calculateHistoricalVolatility(closes, 20, timeframe);
    const obvAll = calculateOBV(candles);
    obv = obvAll.obv;
    obvEma = obvAll.obvEma;
    const macdAll = calculateMACD(closes);
    macdLine = macdAll.macdLine;
    signalLine = macdAll.signalLine;
    const histLine = macdAll.histLine;
    const don = calculateDonchian(candles, CFG.DONCHIAN_N);
    const { distanceFrom52wHigh: dist52Series, momentum12_1: mom12_1Series } =
      compute52wAndMomentumSeries(candles);
    const patterns = detectCandlestickPatterns(candles);

    const brkUp: boolean[] = new Array(n).fill(false);
    const brkDn: boolean[] = new Array(n).fill(false);
    const ttmSqueezeSeries: boolean[] = new Array(n).fill(false);

    for (let i = 0; i < n; i++) {
      if (i >= CFG.BREAKOUT_N && don.upper[i - 1] !== undefined && don.lower[i - 1] !== undefined) {
        brkUp[i] = closes[i] > don.upper[i - 1]!;
        brkDn[i] = closes[i] < don.lower[i - 1]!;
      }

      const bbInsideKc =
        bb.upper[i] !== undefined &&
        kc.upper[i] !== undefined &&
        bb.lower[i] !== undefined &&
        kc.lower[i] !== undefined &&
        bb.upper[i]! < kc.upper[i]! &&
        bb.lower[i]! > kc.lower[i]!;
      ttmSqueezeSeries[i] = bbInsideKc || Boolean(bb.squeeze[i]);
    }

    for (let i = 0; i < n; i++) {
      if (indicatorRows[i] !== undefined) continue;
      indicatorRows[i] = {
        time: candles[i].time,
        open: candles[i].open,
        high: candles[i].high,
        low: candles[i].low,
        close: candles[i].close,
        volume: candles[i].volume,
        ema5: ema5Series ? ema5Series[i] : i === lastIdx ? ema5Last : undefined,
        ema9: ema9Series[i],
        ema19: ema19Series[i],
        ema20: ema20Series[i],
        emaFast: emaFastSeries[i],
        emaMid: emaMidSeries[i],
        ema100: ema100Series ? ema100Series[i] : i === lastIdx ? ema100Last : undefined,
        emaSlow: emaSlowSeries[i],
        sma20: sma20Series ? sma20Series[i] : i === lastIdx ? sma20Last : undefined,
        sma50: sma50Series ? sma50Series[i] : i === lastIdx ? sma50Last : undefined,
        sma100: sma100Series ? sma100Series[i] : i === lastIdx ? sma100Last : undefined,
        sma200: sma200Series[i],
        supertrend: supertrendSeries[i],
        supertrendBull: supertrendBullSeries[i],
        vwap: vwapSeries[i],
        buyerVwap: bsVwap.buyerVwap[i],
        sellerVwap: bsVwap.sellerVwap[i],
        buyVolPct: bsVwap.buyVolPct[i],
        rsi: rsiSeries[i],
        stochRsiK: stochRsiK[i],
        stochRsiD: stochRsiD[i],
        roc10: roc10Series[i],
        momAccel: momAccelSeries[i],
        atr: atrSeries[i],
        adx: adxSeries[i],
        diPlus: diPlusSeries[i],
        diMinus: diMinusSeries[i],
        bbUpper: bb.upper[i],
        bbMid: bb.mid[i],
        bbLower: bb.lower[i],
        bbZ: bb.zScore[i],
        keltnerUpper: kc.upper[i],
        keltnerMid: kc.mid[i],
        keltnerLower: kc.lower[i],
        ttmSqueeze: ttmSqueezeSeries[i],
        histVol: histVolSeries ? histVolSeries[i] : i === lastIdx ? histVolLast : undefined,
        obv: obv[i],
        obvEma: obvEma[i],
        macd: macdLine[i],
        macdSig: signalLine[i],
        macdHist: histLine[i],
        donU: don.upper[i],
        donM: don.mid[i],
        donL: don.lower[i],
        brkUp: brkUp[i],
        brkDn: brkDn[i],
        volMa: volMa[i],
        volSpike: volSpike[i],
        relVol: relVolArr[i],
        distanceFrom52wHigh: dist52Series[i],
        momentum12_1: mom12_1Series[i],
        patterns: patterns[i],
      };
    }
  };

  let tailRsiSeries: (number | undefined)[];
  if (isScreener) {
    const tail = computeScreenerTailRows(candles, timeframe);
    indicatorRows[lastIdx] = tail.lastRow;
    if (prevIdx !== lastIdx) {
      indicatorRows[prevIdx] = tail.prevRow;
    }
    tailRsiSeries = tail.rsiTailSeries;
  } else {
    buildFullSeriesAndRows();
    tailRsiSeries = rsiSeries;
    const volMa0 = indicatorRows[lastIdx].volMa;
    screenerVolMaLast = volMa0;
  }

  const lastRow = indicatorRows[lastIdx];
  const prevRow = indicatorRows[prevIdx];
  const lastVolMa = lastRow.volMa ?? screenerVolMaLast;

  const lastAtr = lastRow.atr ?? Math.max(lastRow.high - lastRow.low, price * 0.01);
  const lastRsi = lastRow.rsi ?? 50;
  const lastAdx = lastRow.adx ?? 20;
  const lastRelVol = lastRow.relVol ?? 1;
  const bbSqueeze = lastRow.ttmSqueeze ?? false;
  const divergence = detectRSIDivergence(candles, tailRsiSeries, lastIdx, 35);
  const efficiencyRatio = calculateEfficiencyRatioCandles(candles, lastIdx, 10);

  const marketStructure: MarketStructureAnalysis = analyzeMarketStructureAt(
    candles,
    lastIdx,
    lastAtr,
    100,
    hasRealVolume,
    lastRelVol
  );
  const mtf: MTFAnalysis = analyzeMultiTimeframe(
    candles,
    timeframe,
    market,
    externalMtfFeeds,
    marketStructure,
    divergence
  );
  const htfBias = mtf.macroBias;

  const avgDollarVol =
    market === 'stocks' && lastVolMa !== undefined && lastVolMa > 0 ? price * lastVolMa * barsPerDay : 0;

  let screenerForcedDir: 'BUY' | 'SELL' | null = null;
  let screenerReachableMask = 0;
  let screenerMaxWinning = 0;
  let screenerMaxScoreUpper = 2;
  let screenerForcedHtfAligned = false;
  let screenerThinLiquidityCap = false;

  if (isScreener) {
    const preTally = computeSignalComparisonTally({
      row: lastRow,
      prevRow,
      price,
      htfBias,
      hasRealVolume,
      marketStructure,
      divergence,
    });
    const preBull = preTally.bullishCount;
    const preBear = preTally.bearishCount;
    const hardThinLiquidityCap =
      market === 'stocks' && lastVolMa !== undefined && lastVolMa > 0 && avgDollarVol < 100_000;
    const trendEnergyReachable =
      lastAdx >= 8 || Boolean(lastRow.brkUp || lastRow.brkDn) || (bbSqueeze && lastAdx >= 6);
    screenerThinLiquidityCap = hardThinLiquidityCap || !trendEnergyReachable;

    // ML vote adds at most +1 and directional reconciliation can flip weak or extreme-stretch setups
    const safeAtrPre = lastAtr > 0 ? lastAtr : Math.max(price * 0.015, 1e-6);
    const d200Pre = lastRow.emaSlow !== undefined ? (price - lastRow.emaSlow) / safeAtrPre : 0;
    const isExtremeStretchPre = d200Pre < -3.7 || d200Pre > 4.0;
    const canStrongBuy = !screenerThinLiquidityCap && preBull >= 2 && preBull >= preBear - 1;
    const canBiasBuy = isExtremeStretchPre || preBull >= preBear - 3;
    const canStrongSell = !screenerThinLiquidityCap && preBear >= 2 && preBear >= preBull - 1;
    const canBiasSell = isExtremeStretchPre || preBear >= preBull - 3;
    const canNeutral = Math.abs(preBull - preBear) <= 1;

    if (canStrongBuy) screenerReachableMask |= 1;
    if (canBiasBuy || canStrongBuy) screenerReachableMask |= 2;
    if (canStrongSell) screenerReachableMask |= 4;
    if (canBiasSell || canStrongSell) screenerReachableMask |= 8;
    if (canNeutral) screenerReachableMask |= 16;

    const matchBuy =
      (canStrongBuy && (!wantedCalls || wantedCalls.has('STRONG BUY'))) ||
      ((canBiasBuy || canStrongBuy) && (!wantedCalls || wantedCalls.has('BUY / BULLISH BIAS')));
    const matchSell =
      (canStrongSell && (!wantedCalls || wantedCalls.has('STRONG SELL'))) ||
      ((canBiasSell || canStrongSell) && (!wantedCalls || wantedCalls.has('SELL / BEARISH BIAS')));
    const matchNeutral =
      canNeutral &&
      targetProfitPct === 0 &&
      maxRiskPct === 0 &&
      (!wantedCalls || wantedCalls.has('NEUTRAL / WAIT'));

    if (!matchBuy && !matchSell && !matchNeutral) {
      if (
        screenerCacheKey &&
        rawCandles.length >= 30 &&
        !(cachedEntry?.preGate && cachedEntry.preGate.reachableSignalsMask === undefined)
      ) {
        const rawFirst = rawCandles[0];
        const rawLast = rawCandles[rawCandles.length - 1];
        setScreenerEvalCache(screenerCacheKey, {
          timestamp: Date.now(),
          len: rawCandles.length,
          firstTime: rawFirst.time,
          lastTime: rawLast.time,
          lastClose: rawLast.close,
          lastVolume: rawLast.volume,
          isFormingBar: validated.report.isFormingBar,
          preGate: {
            isValid: validated.report.isValid,
            avgDollarVol,
            lastAdx,
            coarseRegime: 'DEVELOPING TREND',
            detailedRegime: 'SIDEWAYS / RANGE',
            preSignal: 'NEUTRAL / WAIT',
            preAbsScore: 0,
            htfBias,
            htfAligned: false,
            validatedReversalAllowed: mtf.validatedReversalAllowed,
            initialRiskReward: 0,
            bestTargetPct: null,
            initialSlPct: undefined,
            reachableSignalsMask: screenerReachableMask,
            preFalsePassed: true,
            preCriticalFalse: false,
            preHardWarnings: false,
          },
        });
      }
      return null;
    }

    screenerForcedDir =
      !matchNeutral && matchBuy !== matchSell ? (matchBuy ? 'BUY' : 'SELL') : null;
    if (screenerForcedDir !== null && (targetProfitPct > 0 || maxRiskPct > 0)) {
      screenerMaxWinning = (screenerForcedDir === 'BUY' ? preBull : preBear) + 1;
      const canReachStrong = screenerForcedDir === 'BUY' ? canStrongBuy : canStrongSell;
      screenerMaxScoreUpper = canReachStrong ? 5 : 2;
      screenerForcedHtfAligned =
        (screenerForcedDir === 'BUY' && htfBias === 'BULLISH') ||
        (screenerForcedDir === 'SELL' && htfBias === 'BEARISH') ||
        htfBias === 'NEUTRAL' ||
        mtf.validatedReversalAllowed;
    }
  }

  const fib = calculateFibonacci(candles, CFG.FIB_LOOKBACK);
  const vp = calculateVolumeProfile(candles, CFG.VP_LOOKBACK, CFG.VP_BINS);
  const regimeAnalysis: RegimeAnalysis = detectMarketRegime(
    lastRow,
    candles,
    lastIdx,
    efficiencyRatio,
    bbSqueeze,
    marketStructure,
    divergence,
    timeframe
  );

  let inFib = false;
  if (fib) {
    const fib382 = fib.levels['38.2'];
    const fib618 = fib.levels['61.8'];
    inFib = price >= Math.min(fib382, fib618) && price <= Math.max(fib382, fib618);
  }
  const inVa = vp && !vp.isTickEstimated ? price >= vp.VAL && price <= vp.VAH : false;
  const entryConfluence =
    (inFib && inVa) ||
    (inFib && (marketStructure.inDemandZone || marketStructure.inSupplyZone));

  const setupType = classifySetupType(lastRow, inFib, inVa, bbSqueeze, divergence, marketStructure);

  const savePreGateCache = (
    snapSignal: SignalType,
    snapScore: number,
    htfAlignedVal: boolean,
    rr: number,
    bestTp: number | null,
    initialSlPct: number | null | undefined,
    preFalsePassed: boolean | null,
    preHardWarnings: boolean,
    preCriticalFalse: boolean = false,
    reachableSignalsMask?: number
  ) => {
    if (
      !screenerCacheKey ||
      rawCandles.length < 30 ||
      (cachedEntry?.preGate && cachedEntry.preGate.reachableSignalsMask === undefined)
    ) {
      return;
    }
    const rawFirst = rawCandles[0];
    const rawLast = rawCandles[rawCandles.length - 1];
    setScreenerEvalCache(screenerCacheKey, {
      timestamp: Date.now(),
      len: rawCandles.length,
      firstTime: rawFirst.time,
      lastTime: rawLast.time,
      lastClose: rawLast.close,
      lastVolume: rawLast.volume,
      isFormingBar: validated.report.isFormingBar,
      preGate: {
        isValid: validated.report.isValid,
        avgDollarVol,
        lastAdx,
        coarseRegime: regimeAnalysis.coarseRegime,
        detailedRegime: regimeAnalysis.detailedRegime,
        preSignal: snapSignal,
        preAbsScore: Math.abs(snapScore),
        htfBias,
        htfAligned: htfAlignedVal,
        validatedReversalAllowed: mtf.validatedReversalAllowed,
        initialRiskReward: rr,
        bestTargetPct: bestTp,
        initialSlPct,
        reachableSignalsMask,
        preFalsePassed,
        preCriticalFalse,
        preHardWarnings,
      },
    });
  };

  // Lossless Screener pre-ML upper-bound risk & Min-Gain check BEFORE RS/Ortho/Snap/ML/Backtest
  if (isScreener && screenerForcedDir !== null && (targetProfitPct > 0 || maxRiskPct > 0)) {
    const boundSignal: SignalType =
      screenerForcedDir === 'BUY'
        ? screenerMaxScoreUpper >= 3
          ? 'STRONG BUY'
          : 'BUY / BULLISH BIAS'
        : screenerMaxScoreUpper >= 3
        ? 'STRONG SELL'
        : 'SELL / BEARISH BIAS';
    const boundPlan = computeStructuralTradePlan(
      candles,
      price,
      lastAtr,
      boundSignal,
      lastRow.emaFast,
      lastRow.emaMid,
      lastRow.vwap,
      fib,
      vp,
      tradeStyle,
      market,
      screenerMaxScoreUpper
    );

    if (
      maxRiskPct > 0 &&
      (boundPlan.slPct === null || !Number.isFinite(boundPlan.slPct) || boundPlan.slPct <= 0 || boundPlan.slPct > maxRiskPct)
    ) {
      savePreGateCache(
        boundSignal,
        screenerMaxScoreUpper,
        screenerForcedHtfAligned,
        boundPlan.riskReward ?? 0,
        null,
        boundPlan.slPct,
        true,
        false,
        false,
        screenerReachableMask
      );
      return null;
    }

    if (targetProfitPct > 0) {
      const ubCandExp = computeCausalHorizonExpectedMove(
        candles,
        lastIdx,
        price,
        lastAtr,
        timeframe,
        market,
        effectiveHoldDays,
        efficiencyRatio
      );
      const ubProj = predictHorizonCalibratedMove({
        candles,
        endIdx: lastIdx,
        price,
        atr: lastAtr,
        timeframe,
        market,
        holdDays: effectiveHoldDays,
        efficiencyRatio,
        relVol: lastRelVol,
        regime: regimeAnalysis,
        weightedCompositeScore: 1,
        direction: screenerForcedDir,
        convictionProbPct: 95,
        tp1Pct: boundPlan.tpPct,
        tp2Pct: boundPlan.tp2Pct,
        slPct: boundPlan.slPct,
        avgDailyDollarVolume: avgDollarVol,
        mlEdgeSignedPct: 100,
        htfAligned: true,
      });
      const ubP80 = ubProj.p80HorizonMfePct;
      const ubExpInt = ubProj.expansionIntensity ?? 0;
      const ubMax = Math.max(
        ubProj.potentialMaxMovePct ?? (ubProj.expectedMovePct > 0 ? ubProj.expectedMovePct * 1.35 : 0),
        ubP80 !== null && ubP80 !== undefined && Number.isFinite(ubP80)
          ? ubP80 * 1.24
          : ubExpInt >= 0.32
          ? boundPlan.tp2Pct ?? 0
          : boundPlan.tpPct ?? 0,
        boundPlan.tpPct ?? 0
      );
      const ubExpRaw = Math.max(
        ubProj.expectedMovePct,
        0.88 * ubProj.expectedMovePct + 0.12 * (1.05 * ubCandExp)
      );
      const ubExp = ubMax > 0 ? Math.min(ubExpRaw, ubMax * 0.92) : ubExpRaw;
      const ubEffectiveMax = Math.max(
        ubMax * 1.18,
        ubP80 !== null && ubP80 !== undefined && Number.isFinite(ubP80) ? ubP80 * 1.28 : 0
      );
      const ubFailTarget =
        ubEffectiveMax < targetProfitPct ||
        (ubMax * 0.5 < targetProfitPct * 0.35 && ubExp * 1.15 < targetProfitPct * 0.06);
      const ubRequiredP80 =
        targetProfitPct * (ubExpInt >= 0.46 ? 0.62 : ubExpInt >= 0.34 ? 0.72 : 0.78);
      const ubFailEmpirical =
        ubP80 !== null && ubP80 !== undefined && Number.isFinite(ubP80) && ubP80 < ubRequiredP80;
      if (ubFailTarget || ubFailEmpirical) {
        savePreGateCache(
          boundSignal,
          screenerMaxScoreUpper,
          screenerForcedHtfAligned,
          boundPlan.riskReward ?? 0,
          ubFailTarget ? Number(ubEffectiveMax.toFixed(2)) : null,
          boundPlan.slPct,
          true,
          false,
          false,
          screenerReachableMask
        );
        return null;
      }
    }
  }

  // Causal non-redundant cross-asset signals (Relative Strength vs SPY, Market Regime Gate)
  const rsSnapshot: RelativeStrengthSnapshot =
    market === 'stocks'
      ? computeRelativeStrengthAt(
          candles,
          lastIdx,
          spyCandles,
          market,
          timeframe,
          ALPHA_WEIGHTS.RS_LOOKBACK_DAYS,
          ALPHA_WEIGHTS.RS_RATIO_HIGH_LOOKBACK,
          ALPHA_WEIGHTS.RS_RATIO_NEAR_HIGH_PCT
        )
      : { normalized: 0 };

  const marketContext: MarketContext | undefined =
    flags.enableMarketRegimeGate && market === 'stocks'
      ? computeMarketContextAt(lastBar.time, spyCandles, vixCandles)
      : undefined;

  // Orthogonal Feature Extraction + Regime-Weighted Scoring
  const ortho = extractOrthogonalFeaturesAt(
    lastIdx,
    indicatorRows,
    candles,
    mtf,
    marketStructure,
    regimeAnalysis,
    inFib,
    inVa,
    hasRealVolume,
    market,
    tradeStyle,
    efficiencyRatio,
    fib,
    vp,
    flags.enable52wAndMomentum12_1
  );

  // Rule/Structure snapshot
  const snap = computeBarSignalAt(
    lastIdx,
    indicatorRows,
    candles,
    htfBias,
    inFib,
    inVa,
    vp?.POC,
    bbSqueeze,
    divergence,
    tradeStyle,
    efficiencyRatio,
    marketStructure,
    regimeAnalysis,
    mtf,
    hasRealVolume,
    vp,
    fib,
    {
      relativeStrength: flags.enableRelativeStrength ? rsSnapshot : undefined,
      marketContext,
      market,
      enable52wAndMomentum12_1: flags.enable52wAndMomentum12_1,
    }
  );

  let htfAligned =
    (snap.score > 0 && htfBias === 'BULLISH') ||
    (snap.score < 0 && htfBias === 'BEARISH') ||
    htfBias === 'NEUTRAL' ||
    mtf.validatedReversalAllowed;

  // Structural Trade Plan (computed for candidate signal; recomputed if probability reconciliation flips direction)
  const initialPlan = computeStructuralTradePlan(
    candles,
    price,
    lastAtr,
    snap.signal,
    lastRow.emaFast,
    lastRow.emaMid,
    lastRow.vwap,
    fib,
    vp,
    tradeStyle,
    market,
    Math.abs(snap.score),
    { pocZoneState: snap.pocZoneState, pocTarget: snap.pocTarget }
  );

  const candidateExpectedAbsPct = computeCausalHorizonExpectedMove(
    candles,
    lastIdx,
    price,
    lastAtr,
    timeframe,
    market,
    effectiveHoldDays,
    efficiencyRatio
  );

  // Now materialize full indicatorRows & series history lazily ONLY for surviving Screener candidates
  if (isScreener) {
    buildFullSeriesAndRows(lastVolMa);
  }

  // Causal Indicator Weighting + Self-Learning Validation (Train / Validation / Untouched Holdout)
  const horizonBarsResolved = resolveHorizonBarsCount(effectiveHoldDays, timeframe, market);
  const selfLearningResult = runSelfLearningValidation({
    candles,
    rows: indicatorRows,
    hasRealVolume,
    market,
    timeframe,
    tradeStyle,
    holdDays: effectiveHoldDays,
    endIdx: lastIdx,
    avgDailyDollarVolume: avgDollarVol,
  });
  const causalPrior =
    selfLearningResult.weightsSource === 'causally_tuned'
      ? {
          prior: selfLearningResult.adoptedWeights,
          source: selfLearningResult.weightsSource,
          adjustments: selfLearningResult.adjustments,
        }
      : estimateCausalCategoryPrior(
          indicatorRows,
          candles,
          lastIdx,
          hasRealVolume,
          Math.min(10, Math.max(3, horizonBarsResolved))
        );
  const weightedIndicators: WeightedIndicatorBreakdown = evaluateWeightedIndicatorsAt(
    lastIdx,
    indicatorRows,
    candles,
    hasRealVolume,
    regimeAnalysis,
    marketStructure,
    divergence,
    causalPrior
  );
  const selfLearning: SelfLearningReport = selfLearningResult.report;

  // Causal Walk-Forward ML Ensemble & OOS Probability Calibration
  const mlHorizonBars =
    tradeStyle === 'daytrade' ? Math.min(10, Math.max(5, horizonBarsResolved)) : horizonBarsResolved;
  const { mlMetrics, probabilities, calibration: confidenceCalibration } = runWalkForwardMLPredictor(
    lastIdx,
    indicatorRows,
    candles,
    ortho,
    hasRealVolume,
    market,
    candidateExpectedAbsPct,
    flags.enable52wAndMomentum12_1,
    mlHorizonBars
  );

  // Count Bullish vs Bearish Signals & set final signal strictly from whichever side has more signals
  const initialDirection: 'BUY' | 'SELL' | 'NO TRADE' =
    snap.score > 0 ? 'BUY' : snap.score < 0 ? 'SELL' : 'NO TRADE';
  const signalTally = computeSignalComparisonTally({
    row: lastRow,
    prevRow,
    price,
    htfBias,
    hasRealVolume,
    marketStructure,
    mlMetrics,
    divergence,
  });

  const tallyMargin = Math.abs(signalTally.bullishCount - signalTally.bearishCount);
  const winningSignalCount = Math.max(signalTally.bullishCount, signalTally.bearishCount);
  const pureMlEdge = mlMetrics.mlBuyProb - mlMetrics.mlSellProb;
  const mlReliable = mlMetrics.enabled && mlMetrics.oosSamples >= 15;
  const safeAtrForDir = lastAtr > 0 ? lastAtr : Math.max(price * 0.015, 1e-6);
  const distEma200AtrDir = lastRow.emaSlow !== undefined ? (price - lastRow.emaSlow) / safeAtrForDir : 0;
  const distEma21AtrDir = lastRow.emaFast !== undefined ? (price - lastRow.emaFast) / safeAtrForDir : 0;
  const roc10Dir = lastRow.roc10 ?? 0;

  const hasTrendEnergy =
    lastAdx >= 8 ||
    Boolean(lastRow.brkUp || lastRow.brkDn) ||
    (bbSqueeze && lastAdx >= 6);

  let effectiveProbBull = signalTally.bullishCount;
  let effectiveProbBear = signalTally.bearishCount;

  if (signalTally.winner === 'BULLISH') {
    const overextBullFlip =
      ((distEma200AtrDir > 3.8 && lastRsi > 70) || (roc10Dir > 8.5 && distEma21AtrDir > 2.2)) &&
      ((tallyMargin <= 2 && snap.rawScore <= -1.0) ||
        (distEma200AtrDir > 4.2 && lastRsi > 66 && snap.rawScore <= -0.5));
    const fallingKnifeFlip =
      lastRow.emaSlow !== undefined &&
      distEma200AtrDir < -0.5 &&
      lastRsi < 46 &&
      tallyMargin <= 2 &&
      snap.rawScore <= -0.55;

    if (overextBullFlip || fallingKnifeFlip) {
      snap.score = -1;
      snap.signal = 'SELL / BEARISH BIAS';
      effectiveProbBear = Math.max(signalTally.bearishCount, signalTally.bullishCount + 1);
      snap.reasons.push(
        `Signal Reconciled BEARISH (${overextBullFlip ? 'parabolic exhaustion' : 'below EMA200 roll'}, Raw Score ${snap.rawScore.toFixed(1)})`
      );
    } else {
      const volConfirmedMomentum = !hasRealVolume || lastRelVol >= 1.15 || bbSqueeze;
      const capExtendedBull =
        ((distEma200AtrDir > (volConfirmedMomentum ? 5.2 : 4.7) && lastRsi > (volConfirmedMomentum ? 76 : 71)) ||
          (roc10Dir > (volConfirmedMomentum ? 17.5 : 14.5) && distEma21AtrDir > 2.7)) &&
        !(distEma200AtrDir <= 4.6 && snap.rawScore >= 1.65 && tallyMargin >= 4);
      const isStrongBull =
        hasTrendEnergy &&
        !capExtendedBull &&
        ((tallyMargin >= 2 && winningSignalCount >= 3) ||
          (snap.rawScore >= 0.65 && tallyMargin >= 1 && winningSignalCount >= 4) ||
          (snap.rawScore >= 1.05 && tallyMargin >= 1 && winningSignalCount >= 3));
      const moderateBull = mlReliable && mlMetrics.oosAccuracy >= 68 && pureMlEdge <= -35;
      if (isStrongBull && !moderateBull) {
        snap.score = Math.min(5, Math.max(3, Math.round(winningSignalCount * 0.55)));
        snap.signal = 'STRONG BUY';
      } else {
        snap.score = tallyMargin >= 2 ? 2 : 1;
        snap.signal = 'BUY / BULLISH BIAS';
      }
      snap.reasons.push(
        `Signal Comparison: ${signalTally.bullishCount} Bullish vs ${signalTally.bearishCount} Bearish (${signalTally.neutralCount} Neutral)`
      );
    }
  } else if (signalTally.winner === 'BEARISH') {
    const bullPullbackFlip =
      (tallyMargin <= 2 && snap.rawScore >= 0.85) ||
      (lastRow.emaSlow !== undefined &&
        price > lastRow.emaSlow &&
        ((tallyMargin <= 2 && snap.rawScore > 0.3) ||
          (distEma200AtrDir > 1.8 && snap.rawScore > 0.2)));
    const deepOversoldBounceFlip =
      (distEma200AtrDir < -3.2 &&
        lastRsi < 38 &&
        tallyMargin <= 2 &&
        snap.rawScore >= 0.45) ||
      (distEma200AtrDir < -3.8 && (snap.rawScore >= 0.45 || roc10Dir >= 2.5));

    if (bullPullbackFlip || deepOversoldBounceFlip) {
      snap.score = 1;
      snap.signal = 'BUY / BULLISH BIAS';
      effectiveProbBull = Math.max(signalTally.bullishCount, signalTally.bearishCount + 1);
      snap.reasons.push(
        `Signal Reconciled BULLISH (${bullPullbackFlip ? 'bull pullback above EMA200' : 'deep oversold squeeze'}, Raw Score +${snap.rawScore.toFixed(1)})`
      );
    } else {
      const aboveEmaSlowCap =
        lastRow.emaSlow !== undefined &&
        price > lastRow.emaSlow &&
        !(lastRow.brkDn && lastRelVol >= 1.15) &&
        tallyMargin < 3 &&
        snap.rawScore > -1.15;
      const deepOversoldCap =
        distEma200AtrDir < -4.0 &&
        lastRsi < 34 &&
        !(lastRow.brkDn && lastRelVol >= 1.15 && lastAdx >= 18 && distEma200AtrDir >= -5.2);
      const isStrongBear =
        hasTrendEnergy &&
        !aboveEmaSlowCap &&
        !deepOversoldCap &&
        ((tallyMargin >= 2 && winningSignalCount >= 3) ||
          (snap.rawScore <= -0.65 && tallyMargin >= 1 && winningSignalCount >= 4) ||
          (snap.rawScore <= -1.05 && tallyMargin >= 1 && winningSignalCount >= 3));
      const moderateBear = mlReliable && mlMetrics.oosAccuracy >= 68 && pureMlEdge >= 35;
      if (isStrongBear && !moderateBear) {
        snap.score = -Math.min(5, Math.max(3, Math.round(winningSignalCount * 0.55)));
        snap.signal = 'STRONG SELL';
      } else {
        snap.score = -(tallyMargin >= 2 ? 2 : 1);
        snap.signal = 'SELL / BEARISH BIAS';
      }
      snap.reasons.push(
        `Signal Comparison: ${signalTally.bearishCount} Bearish vs ${signalTally.bullishCount} Bullish (${signalTally.neutralCount} Neutral)`
      );
    }
  } else if (
    regimeAnalysis.coarseRegime !== 'CHOPPY / RANGE' &&
    hasTrendEnergy &&
    Math.abs(snap.rawScore) >= 1.15
  ) {
    if (snap.rawScore >= 1.15) {
      snap.score = 1;
      snap.signal = 'BUY / BULLISH BIAS';
      effectiveProbBull = Math.max(signalTally.bullishCount + 1, signalTally.bearishCount + 1);
      snap.reasons.push(
        `Signal Tie-Break BULLISH (${signalTally.bullishCount}v${signalTally.bearishCount} tally, Raw Score +${snap.rawScore.toFixed(1)})`
      );
    } else {
      snap.score = -1;
      snap.signal = 'SELL / BEARISH BIAS';
      effectiveProbBear = Math.max(signalTally.bearishCount + 1, signalTally.bullishCount + 1);
      snap.reasons.push(
        `Signal Tie-Break BEARISH (${signalTally.bearishCount}v${signalTally.bullishCount} tally, Raw Score ${snap.rawScore.toFixed(1)})`
      );
    }
  } else {
    snap.score = 0;
    snap.signal = 'NEUTRAL / WAIT';
    snap.reasons.push(
      `Signal Comparison Tied: ${signalTally.bullishCount} Bullish vs ${signalTally.bearishCount} Bearish`
    );
  }

  // Keep BUY / SELL / NO TRADE probabilities aligned with the reconciled Bullish vs Bearish winner
  alignProbabilitiesToSignalTally(
    probabilities,
    effectiveProbBull,
    effectiveProbBear,
    signalTally.neutralCount
  );

  const reconciledDirection: 'BUY' | 'SELL' | 'NO TRADE' =
    snap.score > 0 ? 'BUY' : snap.score < 0 ? 'SELL' : 'NO TRADE';
  if (reconciledDirection === 'SELL') {
    snap.warnings = snap.warnings.filter(
      (w) =>
        !w.startsWith('Underperforming SPY') &&
        w !== 'Broad market in risk-off regime' &&
        !w.startsWith('False bullish breakout') &&
        !w.includes('during active uptrend') &&
        !w.startsWith('Low/fading momentum during uptrend') &&
        !w.startsWith('Bullish setup opposes') &&
        !w.startsWith('Overextended +') &&
        !w.startsWith('Extended far above EMA200') &&
        !w.startsWith('RSI oversold (')
    );
  } else if (reconciledDirection === 'BUY') {
    snap.warnings = snap.warnings.filter(
      (w) =>
        !w.startsWith('Oversold swing short zone') &&
        !w.startsWith('Stretched far below EMA200') &&
        !w.startsWith('False bearish breakdown') &&
        !w.startsWith('Macro capitulation / elevated VIX rebound risk') &&
        !w.startsWith('Low/fading momentum during downtrend') &&
        !w.includes('during active downtrend') &&
        !w.startsWith('Bearish setup opposes') &&
        !w.startsWith('RSI oversold (')
    );
  }
  htfAligned =
    (snap.score > 0 && htfBias === 'BULLISH') ||
    (snap.score < 0 && htfBias === 'BEARISH') ||
    htfBias === 'NEUTRAL' ||
    mtf.validatedReversalAllowed;

  const activePlan =
    reconciledDirection === 'NO TRADE'
      ? {
          entryZone: null,
          stopLoss: null,
          takeProfit: null,
          takeProfit2: null,
          tpPct: null,
          tp2Pct: null,
          slPct: null,
          riskReward: null,
        }
      : reconciledDirection === initialDirection
      ? initialPlan
      : computeStructuralTradePlan(
          candles,
          price,
          lastAtr,
          snap.signal,
          lastRow.emaFast,
          lastRow.emaMid,
          lastRow.vwap,
          fib,
          vp,
          tradeStyle,
          market,
          Math.abs(snap.score),
          { pocZoneState: snap.pocZoneState, pocTarget: snap.pocTarget }
        );

  // Calibrate horizon expected move vs TP2 ceiling, downside risk & historical MAE
  const buyProb = probabilities.buyProbability;
  const sellProb = probabilities.sellProbability;
  const noTradeProb = probabilities.noTradeProbability;
  const reconciledConvictionPct =
    reconciledDirection === 'BUY'
      ? Math.max(snap.confidence, buyProb)
      : reconciledDirection === 'SELL'
      ? Math.max(snap.confidence, sellProb)
      : noTradeProb;
  const mlEdgeSignedPct = mlMetrics.enabled
    ? reconciledDirection === 'BUY'
      ? mlMetrics.mlBuyProb - mlMetrics.mlSellProb
      : reconciledDirection === 'SELL'
      ? mlMetrics.mlSellProb - mlMetrics.mlBuyProb
      : 0
    : undefined;
  const projBreakdown = predictHorizonCalibratedMove({
    candles,
    endIdx: lastIdx,
    price,
    atr: lastAtr,
    timeframe,
    market,
    holdDays: effectiveHoldDays,
    efficiencyRatio,
    relVol: lastRelVol,
    regime: regimeAnalysis,
    weightedCompositeScore: weightedIndicators.compositeScore,
    direction: reconciledDirection,
    convictionProbPct: reconciledConvictionPct,
    tp1Pct: activePlan.tpPct,
    tp2Pct: activePlan.tp2Pct,
    slPct: activePlan.slPct,
    avgDailyDollarVolume: avgDollarVol,
    mlEdgeSignedPct,
    htfAligned,
  });
  probabilities.potentialMaxMovePct =
    reconciledDirection === 'NO TRADE'
      ? null
      : projBreakdown.potentialMaxMovePct ?? projBreakdown.expectedMovePct;
  probabilities.p50HorizonMfePct =
    reconciledDirection === 'NO TRADE' ? null : (projBreakdown.p50HorizonMfePct ?? null);
  probabilities.p80HorizonMfePct =
    reconciledDirection === 'NO TRADE' ? null : (projBreakdown.p80HorizonMfePct ?? null);
  probabilities.expansionIntensity =
    reconciledDirection === 'NO TRADE' ? undefined : projBreakdown.expansionIntensity;
  probabilities.probabilityOfTargetPct = projBreakdown.probabilityOfTargetPct;
  probabilities.predictionMaePct = projBreakdown.predictionMaePct;

  if (reconciledDirection !== 'NO TRADE') {
    probabilities.predictedDirection = reconciledDirection;
    const horizonCal = projBreakdown.expectedMovePct > 0 ? projBreakdown.expectedMovePct : candidateExpectedAbsPct;
    const mlMove = probabilities.expectedMovePct > 0 ? probabilities.expectedMovePct : 0;
    let baseCalibrated =
      projBreakdown.expectedMovePct > 0
        ? horizonCal
        : mlMove > 0
        ? 0.88 * horizonCal + 0.12 * mlMove
        : horizonCal;
    if (probabilities.potentialMaxMovePct !== null && probabilities.potentialMaxMovePct > 0) {
      baseCalibrated = Math.min(baseCalibrated, probabilities.potentialMaxMovePct * 0.92);
    }
    const calibratedAbsMove = Number(Math.max(0.15, baseCalibrated).toFixed(2));

    const structuralTarget = resolveStructuralProjectedTarget({
      candles,
      endIdx: lastIdx,
      price,
      atr: lastAtr,
      timeframe,
      market,
      holdDays: effectiveHoldDays,
      signal: snap.signal,
      rsi: lastRsi,
      marketStructure,
      vp,
      fib,
      emaMid: lastRow.emaMid,
      vwap: lastRow.vwap,
      bbMid: lastRow.bbMid,
      bbUpper: lastRow.bbUpper,
      bbLower: lastRow.bbLower,
      tp1Pct: activePlan.tpPct,
      tp2Pct: activePlan.tp2Pct,
      calibratedAbsMove,
      empiricalP50MfePct: projBreakdown.p50HorizonMfePct,
      empiricalP80MfePct: projBreakdown.p80HorizonMfePct,
      expansionIntensity: projBreakdown.expansionIntensity,
    });

    const structAbs = Math.abs(structuralTarget.signedProjectedPct);
    const expIntVal = projBreakdown.expansionIntensity ?? 0.35;
    const potMax = probabilities.potentialMaxMovePct ?? Math.max(calibratedAbsMove, structAbs);
    const cappedStructAbs = Math.min(structAbs, potMax * 0.92);
    let unifiedAbs =
      expIntVal >= 0.42
        ? 0.55 * calibratedAbsMove + 0.45 * cappedStructAbs
        : 0.72 * calibratedAbsMove + 0.28 * Math.min(cappedStructAbs, calibratedAbsMove * 1.4);

    if (activePlan.tpPct !== null && Number.isFinite(activePlan.tpPct) && activePlan.tpPct > 0) {
      unifiedAbs = Math.min(unifiedAbs, activePlan.tpPct);
    }
    if (potMax > 0) {
      unifiedAbs = Math.min(unifiedAbs, potMax);
    }

    const unifiedMovePct = Number(Math.max(0.15, unifiedAbs).toFixed(2));
    const dirSign = reconciledDirection === 'BUY' ? 1 : -1;
    probabilities.expectedMovePct = unifiedMovePct;
    probabilities.projectedPricePct = Number((dirSign * unifiedMovePct).toFixed(2));
    probabilities.projectedTargetSource = structuralTarget.targetSource;
    probabilities.potentialMaxMovePct = Number(
      Math.max(probabilities.potentialMaxMovePct ?? 0, unifiedMovePct).toFixed(2)
    );
  } else {
    probabilities.predictedDirection = 'NO TRADE';
    probabilities.expectedMovePct = 0;
    probabilities.potentialMaxMovePct = null;
    probabilities.p50HorizonMfePct = null;
    probabilities.p80HorizonMfePct = null;
    probabilities.expansionIntensity = undefined;
    probabilities.projectedPricePct = 0;
    probabilities.projectedTargetSource = undefined;
  }

  const plan = activePlan;

  // Lossless Screener early-exit right before running backtest & desk summary
  if (isScreener) {
    const calProjPct = Math.abs(probabilities.projectedPricePct ?? 0);
    const calMaxTargetPct = Math.max(
      calProjPct,
      probabilities.potentialMaxMovePct ??
        (probabilities.expectedMovePct > 0 ? probabilities.expectedMovePct * 1.35 : 0)
    );
    const finalSlPct = plan.slPct;
    let skipScreenerBacktest = false;

    if (wantedCalls) {
      if (!wantedCalls.has('NEUTRAL / WAIT')) {
        const canMatchWanted =
          wantedCalls.has(snap.signal) ||
          (snap.signal === 'STRONG BUY' && wantedCalls.has('BUY / BULLISH BIAS')) ||
          (snap.signal === 'STRONG SELL' && wantedCalls.has('SELL / BEARISH BIAS'));
        if (!canMatchWanted) skipScreenerBacktest = true;
      } else if (wantedCalls.size === 1 && snap.signal !== 'NEUTRAL / WAIT') {
        skipScreenerBacktest = true;
      }
    }
    if (!skipScreenerBacktest && targetProfitPct > 0) {
      const p80Mfe = probabilities.p80HorizonMfePct;
      if (
        calMaxTargetPct < targetProfitPct ||
        (calProjPct < targetProfitPct * 0.35 && (probabilities.expectedMovePct ?? 0) < targetProfitPct * 0.06)
      ) {
        skipScreenerBacktest = true;
      } else if (p80Mfe !== null && p80Mfe !== undefined && Number.isFinite(p80Mfe)) {
          const expInt = probabilities.expansionIntensity ?? 0;
          const requiredP80 =
            targetProfitPct * (expInt >= 0.46 ? 0.62 : expInt >= 0.34 ? 0.72 : 0.78);
          const p50Mfe = probabilities.p50HorizonMfePct;
          if (
            p80Mfe < requiredP80 ||
            (p50Mfe !== null &&
              p50Mfe !== undefined &&
              Number.isFinite(p50Mfe) &&
              p50Mfe < targetProfitPct * 0.28 &&
              expInt < 0.38) ||
            (targetProfitPct >= 10 &&
              (expInt < 0.22 ||
                (calProjPct < targetProfitPct * 0.30 &&
                  (probabilities.expectedMovePct ?? 0) < targetProfitPct * 0.08 &&
                  expInt < 0.25)))
          ) {
            skipScreenerBacktest = true;
          }
      }
      if (
        !skipScreenerBacktest &&
        targetProfitPct >= 8 &&
        reconciledDirection !== 'NO TRADE' &&
        (probabilities.expectedMovePct ?? 0) < targetProfitPct * 0.65 &&
        !(
          targetProfitPct >= 10 &&
          p80Mfe !== null &&
          p80Mfe !== undefined &&
          Number.isFinite(p80Mfe) &&
          p80Mfe >= targetProfitPct * 0.8 &&
          probabilities.p50HorizonMfePct !== null &&
          probabilities.p50HorizonMfePct !== undefined &&
          Number.isFinite(probabilities.p50HorizonMfePct) &&
          probabilities.p50HorizonMfePct >= targetProfitPct * 0.3 &&
          (probabilities.expansionIntensity ?? 0) >= 0.25 &&
          (probabilities.expectedMovePct ?? 0) >= targetProfitPct * 0.5
        )
      ) {
        const safeAtrEx = lastAtr > 0 ? lastAtr : Math.max(price * 0.015, 1e-6);
        const dist200Ex = lastRow.emaSlow !== undefined ? (price - lastRow.emaSlow) / safeAtrEx : null;
        const roc10Ex = lastRow.roc10 ?? 0;
        if (reconciledDirection === 'BUY') {
          const freshBreakoutAllowance = lastRelVol >= 1.45 && dist200Ex !== null && dist200Ex <= 3.8;
          if (
            (dist200Ex !== null && (dist200Ex > 5.2 || (dist200Ex > 4.4 && lastRsi > 62))) ||
            roc10Ex > (freshBreakoutAllowance ? 14.5 : 11.5)
          ) {
            skipScreenerBacktest = true;
          }
        } else if (reconciledDirection === 'SELL') {
          if (
            (dist200Ex !== null && (dist200Ex < -4.2 || dist200Ex > 0.8)) ||
            (lastRsi < 33 && dist200Ex !== null && dist200Ex < -1.5) ||
            (roc10Ex > 3.5 && dist200Ex !== null && dist200Ex < -1.5)
          ) {
            skipScreenerBacktest = true;
          }
        }
      }
    }
    if (
      !skipScreenerBacktest &&
      maxRiskPct > 0 &&
      (finalSlPct === null || !Number.isFinite(finalSlPct) || finalSlPct <= 0 || finalSlPct > maxRiskPct)
    ) {
      skipScreenerBacktest = true;
    }
    if (skipScreenerBacktest) {
      savePreGateCache(
        snap.signal,
        snap.score,
        htfAligned,
        plan.riskReward ?? 0,
        calMaxTargetPct,
        finalSlPct,
        true,
        hasHardRiskWarnings(snap.warnings),
        false
      );
      return null;
    }
  }

  // Realistic Institutional Causal Backtest (with Spread + Fees + Slippage + OOS Parameter Optimizer)
  const backtestDirection: 'long' | 'short' = snap.score <= -1 ? 'short' : 'long';
  const backtestResult = runInstitutionalBacktest(
    {
      candles,
      emaFastSeries,
      emaMidSeries,
      emaSlowSeries,
      rsiSeries,
      atrSeries,
      adxSeries,
      diPlusSeries,
      diMinusSeries,
      macdLine,
      signalLine,
      obv,
      obvEma,
      vwapSeries,
      supertrendBullSeries,
    },
    2,
    tradeStyle,
    backtestDirection,
    market
  );

  // Calibrate Final Confidence
  const dirMlProb =
    snap.score > 0
      ? probabilities.buyProbability
      : snap.score < 0
      ? probabilities.sellProbability
      : probabilities.noTradeProbability;
  const dirTotalProb = probabilities.buyProbability + probabilities.sellProbability;
  const dirSharePct = dirTotalProb > 0 ? (dirMlProb / dirTotalProb) * 100 : dirMlProb;
  const mlDirectionalConviction =
    0.55 * dirSharePct + 0.45 * (100 - probabilities.noTradeProbability);
  const weightedAgreementScore =
    snap.score > 0
      ? Math.max(0, Math.min(100, 50 + weightedIndicators.compositeScore * 65))
      : snap.score < 0
      ? Math.max(0, Math.min(100, 50 - weightedIndicators.compositeScore * 65))
      : 40;
  const tallyDominanceScore = Math.min(95, 52 + tallyMargin * 6);

  let effectiveSnapConf = snap.confidence;
  if (
    snap.signal !== 'NEUTRAL / WAIT' &&
    (reconciledDirection !== initialDirection || snap.confidence < 48)
  ) {
    const totalDirVotes = Math.max(1, signalTally.bullishCount + signalTally.bearishCount);
    const dirDominance = winningSignalCount / totalDirVotes;
    const htfConfAdj = htfAligned ? 6 : -5;
    const adxConfAdj = lastAdx >= 24 ? 8 : lastAdx >= 15 ? 4 : -4;
    const dirWarnPenalty = Math.min(8, snap.warnings.length * 1.5);
    const syncedRuleConf = Math.round(
      Math.max(30, Math.min(90, 38 + dirDominance * 34 + htfConfAdj + adxConfAdj - dirWarnPenalty))
    );
    effectiveSnapConf =
      reconciledDirection !== initialDirection
        ? syncedRuleConf
        : Math.max(snap.confidence, Math.round(0.45 * snap.confidence + 0.55 * syncedRuleConf));
  }

  let finalConfidence =
    snap.signal === 'NEUTRAL / WAIT'
      ? Math.min(48, Math.round(0.6 * snap.confidence + 0.4 * probabilities.noTradeProbability))
      : Math.round(
          0.42 * effectiveSnapConf +
            0.25 * mlDirectionalConviction +
            0.15 * tallyDominanceScore +
            0.18 * weightedAgreementScore
        );

  if (confidenceCalibration.enabled && snap.signal !== 'NEUTRAL / WAIT') {
    finalConfidence = Math.round(0.8 * finalConfidence + 0.2 * confidenceCalibration.calibratedConfidence);
  }

  if (snap.signal !== 'NEUTRAL / WAIT') {
    const d21Last = lastRow.emaFast !== undefined && lastAtr > 0 ? (price - lastRow.emaFast) / lastAtr : 0;
    const d200Last = lastRow.emaSlow !== undefined && lastAtr > 0 ? (price - lastRow.emaSlow) / lastAtr : 0;
    const prevRsiLast = prevRow.rsi ?? lastRsi;
    const isIntraday = tradeStyle === 'daytrade';
    if (snap.score > 0) {
      const mlBullSupport =
        mlMetrics.enabled && mlMetrics.oosAccuracy >= 55 && probabilities.buyProbability >= probabilities.sellProbability + 10;
      if (lastRsi >= 49 && lastRsi <= 76 && d21Last <= (isIntraday ? 1.55 : 2.1) && d200Last <= (isIntraday ? 3.0 : 3.8)) {
        finalConfidence += 7;
      } else if (lastRsi < 44 && !lastRow.brkUp && !mlBullSupport) {
        finalConfidence -= 5;
      } else if (lastRsi < 50 && lastRsi < prevRsiLast && !lastRow.brkUp && !mlBullSupport) {
        finalConfidence -= 2;
      }
      if (!isIntraday && d21Last > 2.35) {
        finalConfidence -= 5;
      }
      if (isIntraday && (d200Last > 3.3 || d21Last > 1.75)) {
        finalConfidence -= 6;
      }
      if (probabilities.buyProbability >= 52 && weightedIndicators.compositeScore >= 0.1) finalConfidence += 5;
    } else if (snap.score < 0) {
      if (lastAdx >= 16 && (isIntraday ? lastRsi <= 56 && lastRsi >= 36 : lastRsi >= 36 && lastRsi <= 58)) finalConfidence += 6;
      else if (lastAdx < 14 || lastRsi < 32) finalConfidence -= 5;
      if (probabilities.sellProbability >= 52 && weightedIndicators.compositeScore <= -0.1) finalConfidence += 5;
    }
  }

  if (mlMetrics.enabled && mlMetrics.overfitRisk === 'HIGH') {
    finalConfidence = Math.max(20, finalConfidence - 5);
    snap.warnings.push(`Elevated ML overfitting gap (${mlMetrics.overfittingGap}% IS-OOS)`);
  }
  if (mlMetrics.enabled && mlMetrics.oosSamples >= 20 && snap.signal !== 'NEUTRAL / WAIT') {
    const rawMlDir =
      mlMetrics.mlBuyProb > mlMetrics.mlSellProb + 5
        ? 'BUY'
        : mlMetrics.mlSellProb > mlMetrics.mlBuyProb + 5
        ? 'SELL'
        : 'NEUTRAL';
    const mlAgrees =
      (snap.score > 0 && rawMlDir === 'BUY') ||
      (snap.score < 0 && rawMlDir === 'SELL');
    const mlOpposes =
      (snap.score > 0 &&
        rawMlDir === 'SELL' &&
        mlMetrics.mlSellProb >= mlMetrics.mlBuyProb + 10) ||
      (snap.score < 0 &&
        rawMlDir === 'BUY' &&
        mlMetrics.mlBuyProb >= mlMetrics.mlSellProb + 10);
    if (mlAgrees && mlMetrics.oosAccuracy >= 55 && mlMetrics.brierScore <= 0.24) {
      finalConfidence = Math.min(95, finalConfidence + 5);
    } else if (mlOpposes && mlMetrics.oosAccuracy >= 54) {
      finalConfidence = Math.max(20, finalConfidence - 7);
      snap.warnings.push(
        `ML Walk-Forward model leans ${rawMlDir} (${mlMetrics.oosAccuracy}% OOS)`
      );
    }
  }
  if (backtestResult.tradesCount >= 4) {
    if (backtestResult.winRate >= 58 && backtestResult.profitFactor >= 1.5 && (backtestResult.expectancyPct ?? 0) > 0) {
      finalConfidence = Math.min(95, finalConfidence + 4);
    }
  }

  // Forming live candle notice
  if (validated.report.isFormingBar && (lastRow.brkUp || lastRow.brkDn)) {
    snap.warnings.push('Live candle still forming — await bar close for final breakout confirmation');
  }

  // Thin dollar-liquidity guard for equities
  if (market === 'stocks' && lastVolMa !== undefined && lastVolMa > 0) {
    if (avgDollarVol < 250_000) {
      snap.warnings.push(
        `Thin liquidity ($${Math.max(1, Math.round(avgDollarVol / 1000))}k/day avg dollar vol) — elevated slippage risk`
      );
      finalConfidence = Math.max(20, finalConfidence - 8);
      if (avgDollarVol < 100_000) {
        if (snap.signal === 'STRONG BUY') {
          snap.signal = 'BUY / BULLISH BIAS';
          snap.score = Math.min(2, snap.score);
        } else if (snap.signal === 'STRONG SELL') {
          snap.signal = 'SELL / BEARISH BIAS';
          snap.score = Math.max(-2, snap.score);
        }
      }
    }
  }

  finalConfidence = Math.round(Math.max(15, Math.min(95, finalConfidence)));

  const absScoreFinal = Math.abs(snap.score);
  const confFloorForStrong = absScoreFinal >= 4 ? 26 : 30;
  if (
    finalConfidence < confFloorForStrong &&
    (snap.signal === 'STRONG BUY' || snap.signal === 'STRONG SELL')
  ) {
    snap.signal = snap.signal === 'STRONG BUY' ? 'BUY / BULLISH BIAS' : 'SELL / BEARISH BIAS';
  }

  // Note: Evaluate final grade & full EvaluationResult so any completed survivor can also satisfy future filter tweaks via cache
  const finalGrade = classifyConvictionGrade(finalConfidence, Math.abs(snap.score));
  const estHigh = estimateTodaysHigh(
    candles,
    price,
    lastAtr,
    lastRow.emaFast,
    lastRow.emaSlow,
    lastRow.macd,
    lastRow.macdSig,
    lastAdx
  );

  const deskSummary = buildQuantitativeDeskSummary(
    symbol,
    tradeStyle,
    snap.signal,
    snap.score,
    finalConfidence,
    finalGrade,
    regimeAnalysis,
    lastAdx,
    htfBias,
    price,
    plan.entryZone,
    plan.stopLoss,
    plan.takeProfit,
    plan.tpPct,
    plan.slPct,
    plan.riskReward,
    snap.warnings,
    backtestResult,
    probabilities,
    mlMetrics
  );

  const result: EvaluationResult = {
    symbol,
    market,
    timeframe,
    tradeStyle,
    dataSource,
    price,
    signal: snap.signal,
    score: snap.score,
    rawScore: snap.rawScore,
    confidence: finalConfidence,
    grade: finalGrade,
    regime: regimeAnalysis.coarseRegime,
    detailedRegime: regimeAnalysis.detailedRegime,
    regimeAnalysis,
    marketContext,
    relativeStrengthScore: market === 'stocks' ? rsSnapshot.normalized : 0,
    relativeStrengthExcessPct: rsSnapshot.excessReturnPct,
    relativeStrengthRatioHigh: rsSnapshot.ratioNear50dHigh,
    distanceFrom52wHigh: flags.enable52wAndMomentum12_1 ? lastRow.distanceFrom52wHigh : undefined,
    momentum12_1: flags.enable52wAndMomentum12_1 ? lastRow.momentum12_1 : undefined,
    setupType,
    adx: Number(lastAdx.toFixed(1)),
    htfBias,
    htfAligned,
    mtf,
    marketStructure,
    probabilities,
    signalTally,
    mlMetrics,
    dataIntegrity: validated.report,
    framework: snap.framework,
    reversalDetails: snap.reversalDetails,
    relVol: Number(lastRelVol.toFixed(2)),
    bbSqueeze,
    divergence,
    rsi: lastRsi,
    atr: lastAtr,
    volatilityRating: regimeAnalysis.volatilityRating,
    volatilityLabel: regimeAnalysis.volatilityLabel,
    vwap: lastRow.vwap,
    buyerVwap: lastRow.buyerVwap,
    sellerVwap: lastRow.sellerVwap,
    buyVolPct: lastRow.buyVolPct,
    emaMid: lastRow.emaMid,
    entryZone: plan.entryZone,
    takeProfit: plan.takeProfit,
    takeProfit2: plan.takeProfit2,
    tpPct: plan.tpPct,
    tp2Pct: plan.tp2Pct,
    stopLoss: plan.stopLoss,
    slPct: plan.slPct,
    riskReward: plan.riskReward,
    estHigh,
    entryConfluence,
    inFib,
    inVa,
    fib,
    vp,
    reasons: snap.reasons,
    warnings: snap.warnings,
    weightedIndicators,
    confidenceCalibration,
    selfLearning,
    deskSummary,
    backtest: backtestResult,
    candles,
    indicators: isScreener ? [lastRow] : indicatorRows,
  };

  if (screenerCacheKey && rawCandles.length >= 30) {
    const rawFirst = rawCandles[0];
    const rawLast = rawCandles[rawCandles.length - 1];
    setScreenerEvalCache(screenerCacheKey, {
      timestamp: Date.now(),
      len: rawCandles.length,
      firstTime: rawFirst.time,
      lastTime: rawLast.time,
      lastClose: rawLast.close,
      lastVolume: rawLast.volume,
      isFormingBar: validated.report.isFormingBar,
      evaluation: isScreener ? result : { ...result, indicators: [lastRow] },
    });
  }

  if (
    isScreener &&
    !passesCachedFullEvaluationGates(
      result,
      wantedCalls,
      minConfidence,
      minWinRate,
      minAbsScore,
      targetProfitPct,
      maxRiskPct
    )
  ) {
    return null;
  }

  return result;
}

/**
 * Full Institutional Quantitative Evaluation Engine
 */
export function evaluateMarketData(
  candles: OHLCV[],
  symbol: string,
  market: MarketType = 'stocks',
  timeframe: Timeframe = '1d',
  dataSource: 'live' | 'simulated' = 'live',
  tradeStyle: TradeStyle = timeframe === '1m' || timeframe === '5m' || timeframe === '15m' || timeframe === '30m' || timeframe === '1h'
    ? 'daytrade'
    : 'swing',
  externalMtfFeeds?: Partial<Record<Timeframe, OHLCV[]>>,
  nowMs?: number,
  alphaOptions?: EvaluationAlphaOptions
): EvaluationResult | null {
  return runEvaluationPipeline(
    candles,
    symbol,
    market,
    timeframe,
    dataSource,
    tradeStyle,
    externalMtfFeeds,
    undefined,
    nowMs,
    alphaOptions
  );
}

/**
 * Exact-parity high-throughput Screener evaluator.
 */
export function evaluateForScreener(
  candles: OHLCV[],
  symbol: string,
  market: MarketType = 'stocks',
  timeframe: Timeframe = '1d',
  tradeStyle: TradeStyle = timeframe === '1m' || timeframe === '5m' || timeframe === '15m' || timeframe === '30m' || timeframe === '1h'
    ? 'daytrade'
    : 'swing',
  gates: ScreenerFastGateOptions = {},
  nowMs?: number,
  alphaOptions?: EvaluationAlphaOptions
): EvaluationResult | null {
  return runEvaluationPipeline(
    candles,
    symbol,
    market,
    timeframe,
    'live',
    tradeStyle,
    undefined,
    gates,
    nowMs,
    alphaOptions
  );
}

/**
 * Format helper matching asset precision
 */
export function formatPrice(x: number | string | undefined | null): string {
  if (x === undefined || x === null) return '-';
  const num = typeof x === 'string' ? parseFloat(x) : x;
  if (!isFinite(num)) return '-';
  const ax = Math.abs(num);
  if (ax >= 1000) return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (ax >= 1) return num.toFixed(4);
  if (ax >= 0.01) return num.toFixed(5);
  return num.toFixed(8);
}