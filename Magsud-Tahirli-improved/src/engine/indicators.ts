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
  OrderExecutionRecommendation,
  FrameworkBreakdown,
  MarketContext,
} from '../types/market';
import { validateAndCleanCandles } from './dataValidation';
import { analyzeMarketStructureAt } from './marketStructure';
import { detectMarketRegime } from './regimeDetector';
import { analyzeMultiTimeframe, resampleCandlesOHLCV } from './mtfAnalyzer';
import { extractOrthogonalFeaturesAt, runWalkForwardMLPredictor } from './mlPredictor';
import { evaluateFalseSignalFilter, getRoundTripTransactionCostPct, hasCriticalFalseSignalRejection } from './falseSignalFilter';
import { runInstitutionalBacktest } from './backtester';
import {
  DEFAULT_MIN_WIN_RATE,
  hasHardRiskWarnings,
  passesPrecisionFilter,
  SNIPER_MIN_ADX,
  SNIPER_MIN_RR,
} from './precisionFilter';
import { computeOrderExecution } from './orderExecution';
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
  RISK_ON_SHORT_PENALTY: 1.35,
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
 * Strictly causal short-period Wilder RSI ending at bar index `idx` (O(1) bounded warmup).
 */
export function computeShortRsiAt(candles: OHLCV[], idx: number, period: number): number | undefined {
  if (idx < period || idx >= candles.length || period <= 0) return undefined;
  const warmupStart = Math.max(1, idx - Math.max(60, period * 20));
  let avgGain = 0;
  let avgLoss = 0;
  let deltaCount = 0;
  for (let k = warmupStart; k <= idx; k++) {
    const diff = candles[k].close - candles[k - 1].close;
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    if (deltaCount < period) {
      avgGain += g;
      avgLoss += l;
      deltaCount++;
      if (deltaCount === period) {
        avgGain /= period;
        avgLoss /= period;
      }
    } else {
      avgGain = (avgGain * (period - 1) + g) / period;
      avgLoss = (avgLoss * (period - 1) + l) / period;
    }
  }
  if (deltaCount < period) return undefined;
  if (avgLoss === 0) return avgGain > 0 ? 100 : 50;
  return 100 - 100 / (1 + avgGain / avgLoss);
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
  uptrendPullbackSetup?: boolean;
  bearBounceShortSetup?: boolean;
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
    /** True only for the broad Standard screener; never enabled for Analyzer or Sniper mode. */
    broadScreenerMode?: boolean;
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

  // 1. Unified Trend Structure + Supertrend + VWAP (single consolidated pillar, no double counting!)
  let trendSignal = 0;
  if (row.emaFast !== undefined && row.emaSlow !== undefined) {
    const emaMid = row.emaMid ?? row.emaSlow;
    const fullBull = (row.ema9 ?? row.emaFast) > row.emaFast && row.emaFast > emaMid && emaMid > row.emaSlow && price > row.emaSlow;
    const fullBear = (row.ema9 ?? row.emaFast) < row.emaFast && row.emaFast < emaMid && emaMid < row.emaSlow && price < row.emaSlow;

    if (fullBull) {
      trendSignal += 1.4;
      reasons.push('[TREND] Unified EMA(9/21/50/200) bullish trend stack active');
    } else if (fullBear) {
      trendSignal -= 1.4;
      reasons.push('[TREND] Unified EMA(9/21/50/200) bearish distribution stack active');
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

    if (row.supertrendBull !== undefined) {
      trendSignal += row.supertrendBull ? 0.45 : -0.45;
      reasons.push(
        row.supertrendBull
          ? `[SUPERTREND] Bullish trailing support at ${formatPrice(row.supertrend)}`
          : `[SUPERTREND] Bearish trailing resistance at ${formatPrice(row.supertrend)}`
      );
    }

    if (row.vwap !== undefined && row.vwap > 0) {
      const vw = isDaytrade ? 0.5 : 0.25;
      if (price > row.vwap) {
        trendSignal += vw;
        if (isDaytrade) reasons.push('[VWAP] Price holding above intraday institutional VWAP');
      } else {
        trendSignal -= vw;
        if (isDaytrade) reasons.push('[VWAP] Price trading below intraday institutional VWAP');
      }
    }
  }

  // Framework Pillar 1: Trend -> EMA (fast 21) + Donchian Channels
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
  if (donBullTrend) {
    fwTrendDelta = donPos >= 0.65 ? 0.65 : 0.45;
    trendSignal += fwTrendDelta;
    reasons.push(`[FRAMEWORK·TREND] EMA21 + Donchian bullish channel (${Math.round(donPos * 100)}% pos)`);
  } else if (donBearTrend) {
    fwTrendDelta = donPos <= 0.35 ? -0.65 : -0.45;
    trendSignal += fwTrendDelta;
    reasons.push(`[FRAMEWORK·TREND] EMA21 + Donchian bearish channel (${Math.round(donPos * 100)}% pos)`);
  } else if (row.donM !== undefined) {
    fwTrendDelta = price > row.donM ? 0.15 : -0.15;
    trendSignal += fwTrendDelta;
  }

  netEdge += Math.max(-2.15, Math.min(2.15, trendSignal));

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
    } else {
      if (hasRealVolume && relVol < 0.9) structSignal -= 0.25;
      warnings.push(
        !volOk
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
    } else {
      if (hasRealVolume && relVol < 0.9) structSignal += 0.25;
      warnings.push(
        !volOk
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
    rsi > (row.emaFast !== undefined && row.emaSlow !== undefined && row.emaFast > row.emaSlow && adx >= 22 ? 78 : 74)
  ) {
    const confirmedOverboughtRoll = rsi >= 80 && (rsi < prevRsi || bearCandleTags.length > 0 || divergence === 'bearish');
    momSignal -= confirmedOverboughtRoll ? 0.8 : 0.55;
    warnings.push(`RSI overbought (${rsi.toFixed(1)}) — exhaustion pullback risk`);
  } else if (row.emaFast !== undefined && row.emaSlow !== undefined && row.emaFast > row.emaSlow && rsi >= 42 && rsi <= 60 && rsi > prevRsi) {
    momSignal += 0.4;
    reasons.push(`[RSI] Healthy uptrend pullback turning up (${rsi.toFixed(1)})`);
  } else if (bearTrendStack && rsi >= 40 && rsi <= 58 && rsi < prevRsi) {
    // Bearish mirror of the uptrend-pullback rule above (42-60 rising -> 40-58 falling).
    // Previously only longs received this credit, so short setups were systematically under-scored.
    momSignal -= 0.4;
    reasons.push(`[RSI] Weak downtrend rally rolling over (${rsi.toFixed(1)})`);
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
  if (inFib && inVa) {
    if (bullHoldCandle) {
      fwEntryDelta = nearVal || nearPoc ? 0.7 : 0.55;
      fwEntryBull = true;
      netEdge += fwEntryDelta;
      reasons.push('[FRAMEWORK·ENTRY] Fib golden retracement + Volume Profile Value Area support');
    } else if (bearRejectCandle) {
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

  // Framework Pillar 4: Trend Reversal -> MACD + Volume + Breakout + Candlestick patterns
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
  const brkBullRev = Boolean(
    row.brkUp ||
      structure?.bos === 'BULLISH' ||
      structure?.choch === 'BULLISH' ||
      (row.donM !== undefined && price > row.donM && prevRow.close <= (prevRow.donM ?? prevRow.close))
  );
  const brkBearRev = Boolean(
    row.brkDn ||
      structure?.bos === 'BEARISH' ||
      structure?.choch === 'BEARISH' ||
      (row.donM !== undefined && price < row.donM && prevRow.close >= (prevRow.donM ?? prevRow.close))
  );
  const candleBullRev = bullCandleTags.length > 0 || (closePos >= 0.72 && row.close > row.open && prevRow.close < prevRow.open);
  const candleBearRev = bearCandleTags.length > 0 || (closePos <= 0.28 && row.close < row.open && prevRow.close > prevRow.open);

  const bullRevList: string[] = [];
  if (macdBullRev) bullRevList.push('MACD');
  if (volBullRev) bullRevList.push('Volume');
  if (brkBullRev) bullRevList.push('Breakout');
  if (candleBullRev) bullRevList.push('Candlestick');
  const bearRevList: string[] = [];
  if (macdBearRev) bearRevList.push('MACD');
  if (volBearRev) bearRevList.push('Volume');
  if (brkBearRev) bearRevList.push('Breakout');
  if (candleBearRev) bearRevList.push('Candlestick');

  const bullRevHits = bullRevList.length;
  const bearRevHits = bearRevList.length;
  let fwRevDelta = 0;
  if (bullRevHits >= 3 && bullRevHits > bearRevHits) {
    fwRevDelta = bullRevHits === 4 ? 0.95 : 0.65;
    netEdge += fwRevDelta;
    reasons.push(`[FRAMEWORK·REVERSAL] Bullish Trend Reversal ${bullRevHits}/4 (${bullRevList.join(' + ')})`);
  } else if (bearRevHits >= 3 && bearRevHits > bullRevHits) {
    fwRevDelta = bearRevHits === 4 ? -0.95 : -0.65;
    netEdge += fwRevDelta;
    reasons.push(`[FRAMEWORK·REVERSAL] Bearish Trend Reversal ${bearRevHits}/4 (${bearRevList.join(' + ')})`);
  } else if (bullRevHits === 2 && macdBullRev && netEdge > 0) {
    fwRevDelta = 0.25;
    netEdge += fwRevDelta;
  } else if (bearRevHits === 2 && macdBearRev && netEdge < 0) {
    fwRevDelta = -0.25;
    netEdge += fwRevDelta;
  }

  // 6. Framework Pillar 3: Support/Resistance -> EMA200 + RSI + Volatility Control
  const reversalOverride = Boolean(mtfAnalysis?.validatedReversalAllowed);
  const distEma21Atr = row.emaFast !== undefined && atr > 0 ? (price - row.emaFast) / atr : 0;
  const distEma200Atr = row.emaSlow !== undefined && atr > 0 ? (price - row.emaSlow) / atr : 0;
  const volRating = regimeAnalysis?.volatilityRating ?? 5;

  const mc = alphaContext?.marketContext;
  const stockRsi2 = i >= 15 ? computeShortRsiAt(candles, i, 2) : undefined;
  const stockRsi5 = i >= 15 ? computeShortRsiAt(candles, i, 5) : undefined;
  const atrPct = price > 0 ? (atr / price) * 100 : 2.5;
  const rngBar = Math.max(row.high - row.low, 1e-8);
  const ibsVal = (row.close - row.low) / rngBar;
  const marketWashoutDip = Boolean(
    mc &&
      ((mc.spyRet3Pct !== undefined &&
        mc.spyRet3Pct <= -2.5 &&
        mc.spyRsi5 !== undefined &&
        mc.spyRsi5 <= 24) ||
        (mc.spyRsi5 !== undefined && mc.spyRsi5 <= 22))
  );
  const uptrendPullbackSetup = Boolean(
    alphaContext?.market === 'stocks' &&
      !isDaytrade &&
      i >= 60 &&
      row.emaSlow !== undefined &&
      row.emaMid !== undefined &&
      row.emaMid > row.emaSlow &&
      distEma200Atr >= -2.0 &&
      distEma200Atr <= 3.5 &&
      volRating <= 5 &&
      stockRsi2 !== undefined &&
      stockRsi5 !== undefined &&
      marketWashoutDip &&
      ((mc?.spyRet3Pct !== undefined && mc.spyRet3Pct <= -2.5 && stockRsi5 <= 28) ||
        (price > row.emaSlow && (stockRsi5 <= 28 || stockRsi2 <= 8)) ||
        (ibsVal <= 0.45 && stockRsi5 <= 26))
  );
  const earlyTrendTurnSetup = Boolean(
    alphaContext?.market === 'stocks' &&
      !isDaytrade &&
      i >= 60 &&
      row.emaSlow !== undefined &&
      row.emaMid !== undefined &&
      row.emaFast !== undefined &&
      price > row.emaSlow &&
      row.emaMid < row.emaSlow &&
      row.emaFast > row.emaMid &&
      adx >= 22 &&
      diSpread > 3 &&
      atrPct <= 2.5 &&
      rsi >= 50 &&
      rsi <= 68
  );
  const stockPullbackDip = Boolean(
    alphaContext?.market === 'stocks' &&
      !isDaytrade &&
      !uptrendPullbackSetup &&
      i >= 60 &&
      row.emaSlow !== undefined &&
      row.emaMid !== undefined &&
      price > row.emaSlow &&
      row.emaMid > row.emaSlow &&
      distEma200Atr >= 0 &&
      distEma200Atr <= 3.0 &&
      volRating <= 4 &&
      atrPct <= 2.6 &&
      rsi >= 36 &&
      rsi <= 62 &&
      stockRsi2 !== undefined &&
      stockRsi5 !== undefined &&
      (stockRsi2 <= 12 || (stockRsi5 <= 28 && ibsVal <= 0.45)) &&
      (mc === undefined || (mc.regime !== 'RISK_OFF' && (mc.spyRsi5 === undefined || mc.spyRsi5 < 72)))
  );
  const bearBounceShortSetup = Boolean(
    alphaContext?.market === 'stocks' &&
      !isDaytrade &&
      i >= 60 &&
      row.emaSlow !== undefined &&
      row.emaMid !== undefined &&
      price < row.emaSlow &&
      row.emaMid < row.emaSlow &&
      distEma200Atr >= -2.2 &&
      distEma21Atr > 0.5 &&
      rsi >= 38 &&
      rsi <= 68 &&
      stockRsi2 !== undefined &&
      stockRsi5 !== undefined &&
      stockRsi2 >= 88 &&
      (mc === undefined ||
        (mc.regime === 'RISK_OFF' &&
          mc.spyAboveEma50 === false &&
          (mc.spyRsi5 === undefined || mc.spyRsi5 >= 35)))
  );

  if (uptrendPullbackSetup) {
    netEdge += 2.25;
    reasons.push(
      `[FRAMEWORK·PULLBACK] Market washout pullback setup (RSI5 ${stockRsi5!.toFixed(0)}, RSI2 ${stockRsi2!.toFixed(0)}, SPY RSI5 ${mc?.spyRsi5 ?? '-'})`
    );
  } else if (stockPullbackDip) {
    netEdge += 1.25;
    reasons.push(
      `[FRAMEWORK·PULLBACK] Calm uptrend pullback setup (RSI2 ${stockRsi2!.toFixed(0)}, RSI5 ${stockRsi5!.toFixed(0)})`
    );
  } else if (earlyTrendTurnSetup) {
    netEdge += 0.75;
    reasons.push(
      `[FRAMEWORK·TREND_TURN] Early structural trend reversal above EMA200 (ADX ${adx.toFixed(1)}, DI+ > DI-)`
    );
  } else if (bearBounceShortSetup) {
    netEdge -= 1.65;
    reasons.push(
      `[FRAMEWORK·PULLBACK] Bearish relief bounce into downtrend resistance (RSI5 ${stockRsi5!.toFixed(0)}, RSI2 ${stockRsi2!.toFixed(0)})`
    );
  }

  // Short-term EMA21 control & extreme parabolic blowoff check
  if (row.emaFast !== undefined && atr > 0) {
    if (!uptrendPullbackSetup && !stockPullbackDip && !bearBounceShortSetup) {
      if (distEma21Atr >= 0 && distEma21Atr <= 3.0 && netEdge > 0.3) {
        netEdge += 0.35;
      } else if (distEma21Atr < -0.15 && netEdge > 0.25 && !reversalOverride) {
        netEdge -= 0.85; // Buying below EMA21 empirically hits only ~44-47%
      } else if (distEma21Atr > 0.15 && netEdge < -0.25 && !reversalOverride) {
        netEdge += 0.85; // Shorting above EMA21 empirically hits only ~36%
      }
    }

    const bullBlowoffLim = isDaytrade ? 3.4 : 3.6;
    if ((distEma21Atr > bullBlowoffLim && rsi >= 72) || ((row.bbZ ?? 0) > 2.7 && rsi >= 75)) {
      netEdge -= 0.9;
      warnings.push(`Overextended +${distEma21Atr.toFixed(1)} ATR above EMA21 — chasing risk`);
    } else if ((distEma21Atr < -bullBlowoffLim && rsi <= 26) || ((row.bbZ ?? 0) < -2.7 && rsi <= 24)) {
      netEdge += 0.8;
      warnings.push(`Stretched ${distEma21Atr.toFixed(1)} ATR below EMA21 — snapback bounce risk`);
    }
  }

  // Macro EMA200 + RSI Support/Resistance dynamics (biggest empirical win-rate separator)
  let fwSrDelta = 0;
  let fwSrBull = false;
  let fwSrBear = false;
  if (row.emaSlow !== undefined && atr > 0) {
    if (netEdge > 0.35) {
      if (distEma200Atr >= -0.5 && distEma200Atr <= 2.8 && rsi >= 42 && rsi <= 72) {
        fwSrDelta = distEma200Atr <= 2.2 ? 0.65 : 0.45;
        fwSrBull = true;
        netEdge += fwSrDelta;
        reasons.push(`[FRAMEWORK·S/R] EMA200 support held (+${distEma200Atr.toFixed(1)} ATR) & RSI ${rsi.toFixed(1)} healthy`);
      } else if (Math.abs(distEma200Atr) <= 0.9 && rsi < 38 && rsi > prevRsi) {
        fwSrDelta = 0.45;
        fwSrBull = true;
        netEdge += fwSrDelta;
        reasons.push(`[FRAMEWORK·S/R] Reclaiming EMA200 support from RSI ${rsi.toFixed(1)} bounce`);
      } else if (distEma200Atr > 4.4) {
        fwSrDelta = -1.65;
        netEdge += fwSrDelta;
        warnings.push(`Extended far above EMA200 (+${distEma200Atr.toFixed(1)} ATR) — mean-reversion risk`);
      } else if (distEma200Atr > 3.2) {
        fwSrDelta = row.brkUp ? -1.4 : -1.0;
        netEdge += fwSrDelta;
        warnings.push(`Extended far above EMA200 (+${distEma200Atr.toFixed(1)} ATR) — mean-reversion risk`);
      }
    } else if (netEdge < -0.35) {
      if (distEma200Atr >= -2.8 && distEma200Atr <= 0.4 && rsi >= 28 && rsi <= 56) {
        fwSrDelta = distEma200Atr >= -2.3 ? -0.65 : -0.45;
        fwSrBear = true;
        netEdge += fwSrDelta;
        reasons.push(`[FRAMEWORK·S/R] EMA200 resistance rejection (${distEma200Atr.toFixed(1)} ATR) & RSI ${rsi.toFixed(1)} capped`);
      } else if (Math.abs(distEma200Atr) <= 0.9 && rsi > 65 && rsi < prevRsi) {
        fwSrDelta = -0.45;
        fwSrBear = true;
        netEdge += fwSrDelta;
        reasons.push(`[FRAMEWORK·S/R] Rejecting EMA200 resistance from RSI ${rsi.toFixed(1)} rollover`);
      } else if (distEma200Atr < -3.6) {
        fwSrDelta = 1.45;
        netEdge += fwSrDelta;
        warnings.push(`Stretched far below EMA200 (${distEma200Atr.toFixed(1)} ATR) — snapback bounce risk`);
      } else if (distEma200Atr < -2.9) {
        fwSrDelta = 0.85;
        netEdge += fwSrDelta;
        warnings.push(`Stretched far below EMA200 (${distEma200Atr.toFixed(1)} ATR) — snapback bounce risk`);
      }
    }
  }

  // Empirical Volatility Asymmetry (calm swing equities drift up cleanly; explosive vol swing equities bleed)
  if (hasRealVolume) {
    if (netEdge > 0.3) {
      if (volRating <= 4) {
        netEdge += 0.55;
        reasons.push(`[QUALITY] Controlled volatility trend posture (Vol ${volRating}/10)`);
      } else if (volRating === 5) {
        netEdge += 0.25;
        reasons.push(`[QUALITY] Controlled volatility trend posture (Vol ${volRating}/10)`);
      } else if (!isDaytrade && volRating >= 7) {
        netEdge -= 1.35;
      } else if (!isDaytrade && volRating === 6) {
        netEdge -= 0.7;
      }
    } else if (netEdge < -0.35) {
      if (!isDaytrade && volRating >= 7) {
        netEdge += 0.95; // Shorting high-volatility names triggers violent squeeze reversals
      } else if (!isDaytrade && volRating === 6) {
        netEdge += 0.45;
      }
    }
  }

  // 20-bar Directional Persistence (smoothness of accumulation / distribution)
  if (i >= 20) {
    let upCount = 0;
    for (let k = i - 19; k <= i; k++) {
      if (candles[k].close > candles[k - 1].close) upCount++;
    }
    if (upCount >= 12 && netEdge > 0.4) {
      netEdge += 0.3;
    } else if (upCount <= 7 && netEdge < -0.4) {
      netEdge -= 0.3;
    }
  }

  // 7. Regime Noise Dampening
  if (adx < 14 && !uptrendPullbackSetup) netEdge *= 0.6;
  if (efficiencyRatio < 0.14 && adx < 20 && !uptrendPullbackSetup) {
    netEdge *= 0.78;
    warnings.push(`Low directional efficiency (ER ${efficiencyRatio.toFixed(2)}) — choppy price noise`);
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
    if (alphaContext.marketContext.regime === 'RISK_OFF' && netEdge > 0 && !uptrendPullbackSetup) {
      netEdge -= ALPHA_WEIGHTS.RISK_OFF_LONG_PENALTY;
    } else if (alphaContext.marketContext.regime === 'RISK_ON' && netEdge < 0) {
      netEdge += ALPHA_WEIGHTS.RISK_ON_SHORT_PENALTY;
    }
  }

  let clampedRaw = Math.max(-7, Math.min(7, netEdge));
  if (uptrendPullbackSetup && clampedRaw < 2.8) {
    clampedRaw = 2.8;
  } else if (bearBounceShortSetup && clampedRaw > -2.8) {
    clampedRaw = -2.8;
  }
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

  const nonMinorWarnCount = warnings.filter(
    (w) =>
      !w.startsWith('Extended far above EMA200') &&
      !w.startsWith('Stretched far below EMA200') &&
      !w.startsWith('Overextended +') &&
      !w.startsWith('Stretched ')
  ).length;

  // Empirically calibrated directional qualification rules (two-tier: STRONG stays high-conviction, BUY/SELL BIAS surfaces normal-day quality setups)
  const ema21CtrlBull = row.emaFast === undefined || price >= row.emaFast || reversalOverride || uptrendPullbackSetup || stockPullbackDip;
  const ema21CtrlBear = row.emaFast === undefined || price <= row.emaFast || reversalOverride || bearBounceShortSetup;
  const volCtrlStrongBull =
    !hasRealVolume ||
    isDaytrade ||
    volRating <= 4 ||
    (volRating === 5 && (clampedRaw >= 2.85 || uptrendPullbackSetup || earlyTrendTurnSetup));
  const volCtrlAnyBull =
    !hasRealVolume ||
    isDaytrade ||
    volRating <= 5 ||
    (volRating === 6 && adx >= 19 && (Boolean(structure?.inDemandZone) || bullRevHits >= 3 || uptrendPullbackSetup || stockPullbackDip));
  const volCtrlStrongBear = !hasRealVolume || isDaytrade || volRating <= 5;
  const volCtrlAnyBear =
    !hasRealVolume ||
    isDaytrade ||
    volRating <= 5 ||
    (volRating === 6 && adx >= 20 && (Boolean(structure?.inSupplyZone) || bearRevHits >= 3));
  const macroHeadroomStrongBull =
    row.emaSlow === undefined ||
    uptrendPullbackSetup ||
    earlyTrendTurnSetup ||
    distEma200Atr <= 2.2 ||
    (distEma200Atr <= 2.7 && volRating <= 4 && rsi <= 65);
  const macroHeadroomBear =
    row.emaSlow === undefined ||
    bearBounceShortSetup ||
    distEma200Atr >= -2.2 ||
    (distEma200Atr >= -2.5 && diSpread <= -12 && rsi >= 35);

  const bullRevStrong = bullRevHits >= 3 || (bullRevHits >= 2 && macdBullRev);
  const bearRevStrong = bearRevHits >= 3 || (bearRevHits >= 2 && macdBearRev);
  const adxStrongBullOk = adx >= 20 || uptrendPullbackSetup || ((bbSqueeze || row.brkUp || bullRevHits >= 3) && adx >= 17);
  const adxStrongBearOk = adx >= 20 || bearBounceShortSetup || ((bbSqueeze || row.brkDn || bearRevHits >= 3) && adx >= 17);
  const diBullOk = diSpread >= 2 || bullRevStrong || uptrendPullbackSetup || stockPullbackDip;
  const diBearOk = diSpread <= -2 || bearRevStrong || bearBounceShortSetup;
  const bullTrendFrameOk = donBullTrend || row.brkUp || bullRevHits >= 2 || inFib || inVa || Boolean(structure?.inDemandZone) || uptrendPullbackSetup || earlyTrendTurnSetup;
  const bearTrendFrameOk = donBearTrend || row.brkDn || bearRevHits >= 2 || Boolean(structure?.inSupplyZone) || bearBounceShortSetup;
  const bearCounterMacroRisk =
    !isDaytrade &&
    alphaContext?.market === 'stocks' &&
    !reversalOverride &&
    !bearBounceShortSetup &&
    bearRevHits < 3 &&
    ((row.emaSlow !== undefined && price > row.emaSlow) || htfBias === 'BULLISH');

  const hasEquityMarketCtx = alphaContext?.market === 'stocks' && !isDaytrade && mc !== undefined;
  const broadScreenerMode = alphaContext?.broadScreenerMode === true;
  const bullRiskOffBlocked = hasEquityMarketCtx && mc.regime === 'RISK_OFF' && !uptrendPullbackSetup;
  const bullStrongOverboughtBlocked =
    hasEquityMarketCtx && !uptrendPullbackSetup && mc.spyRsi5 !== undefined && mc.spyRsi5 >= 62;
  const bullAnyOverboughtBlocked =
    hasEquityMarketCtx && !uptrendPullbackSetup && !stockPullbackDip && mc.spyRsi5 !== undefined && mc.spyRsi5 >= 74;
  // RSI extremes are treated as reversal opportunities only when price confirms
  // the turn; this avoids both ignoring oversold bounces and shorting a rising squeeze.
  const oversoldBounceConfirmation =
    broadScreenerMode &&
    rsi <= 30 &&
    (rsi > prevRsi || bullCandleTags.length > 0 || divergence === 'bullish' ||
      structure?.liquiditySweep === 'BULLISH_SWEEP' ||
      (Boolean(structure?.inDemandZone) && closePos >= 0.55));
  const overboughtRollConfirmation =
    broadScreenerMode &&
    rsi >= 76 &&
    (rsi < prevRsi || bearCandleTags.length > 0 || divergence === 'bearish' ||
      structure?.liquiditySweep === 'BEARISH_SWEEP' ||
      structure?.bos === 'BEARISH' || structure?.choch === 'BEARISH');

  const calmHighQualBull =
    volCtrlStrongBull &&
    macroHeadroomStrongBull &&
    ema21CtrlBull &&
    adxStrongBullOk &&
    diBullOk &&
    bullTrendFrameOk &&
    !bullRiskOffBlocked &&
    !bullStrongOverboughtBlocked &&
    (!hasEquityMarketCtx || uptrendPullbackSetup || earlyTrendTurnSetup || (volRating <= 4 && atrPct <= 2.4)) &&
    (htfBias !== 'BEARISH' || reversalOverride || uptrendPullbackSetup) &&
    rsi <= (volRating <= 4 ? 72 : 69) &&
    nonMinorWarnCount < (clampedRaw >= 3.2 ? 3 : 2);

  const bearRiskOnCounter =
    !isDaytrade &&
    alphaContext?.market === 'stocks' &&
    mc?.regime === 'RISK_ON';

  const bearSpyBullishGuard =
    hasEquityMarketCtx &&
    (mc.regime !== 'RISK_OFF' ||
      mc.spyAboveEma50 === true ||
      (mc.spyRsi5 !== undefined && mc.spyRsi5 >= 52));
  const bearAnySpyGuard =
    hasEquityMarketCtx &&
    (mc.regime === 'RISK_ON' || (mc.spyRsi5 !== undefined && mc.spyRsi5 >= 60));

  const highQualBear =
    volCtrlStrongBear &&
    macroHeadroomBear &&
    ema21CtrlBear &&
    adxStrongBearOk &&
    diBearOk &&
    bearTrendFrameOk &&
    !bearRiskOnCounter &&
    !bearSpyBullishGuard &&
    (row.emaSlow === undefined || (price < row.emaSlow && (row.emaMid === undefined || row.emaMid < row.emaSlow))) &&
    (htfBias !== 'BULLISH' || reversalOverride || bearBounceShortSetup) &&
    rsi >= 35 &&
    rsi <= 65 &&
    nonMinorWarnCount < (clampedRaw <= -3.2 ? 3 : 2);

  const laggardRsStrongBlocked =
    hasEquityMarketCtx &&
    !uptrendPullbackSetup &&
    rsSnap?.excessReturnPct !== undefined &&
    rsSnap.excessReturnPct <= -3.0;
  const laggardRsAnyBlocked =
    hasEquityMarketCtx &&
    !uptrendPullbackSetup &&
    !stockPullbackDip &&
    rsSnap?.excessReturnPct !== undefined &&
    rsSnap.excessReturnPct <= -8.0;

  const anyBuyAdxOk = adx >= (hasEquityMarketCtx ? 18 : 17) || uptrendPullbackSetup || stockPullbackDip || ((row.brkUp || bbSqueeze || bullRevHits >= 3 || Boolean(structure?.inDemandZone)) && adx >= 15);
  const anySellAdxOk = adx >= 18 || bearBounceShortSetup || ((row.brkDn || bbSqueeze || bearRevHits >= 3 || Boolean(structure?.inSupplyZone)) && adx >= 15);
  const sellStrongBlocked = bearRiskOnCounter || bearSpyBullishGuard;
  const sellMacroBlocked =
    bearCounterMacroRisk ||
    bearRiskOnCounter ||
    bearAnySpyGuard ||
    (hasEquityMarketCtx && row.emaSlow !== undefined && (price >= row.emaSlow || distEma200Atr < -2.6 || (row.emaMid !== undefined && row.emaMid >= row.emaSlow)));

  // Standard mode is designed to discover developing setups, not to wait for every
  // macro filter to align. Clear local evidence can outweigh a broad-market veto;
  // those trades remain BUY/SELL BIAS and are ranked below cleaner confirmations.
  const localBullConfirmation = Boolean(
    row.brkUp ||
      structure?.bos === 'BULLISH' ||
      structure?.choch === 'BULLISH' ||
      bullRevHits >= 2 ||
      uptrendPullbackSetup ||
      stockPullbackDip ||
      earlyTrendTurnSetup ||
      (clampedRaw >= 2.0 && diSpread >= 2 && momSignal >= 0) ||
      oversoldBounceConfirmation
  );
  const localBearConfirmation = Boolean(
    row.brkDn ||
      structure?.bos === 'BEARISH' ||
      structure?.choch === 'BEARISH' ||
      bearRevHits >= 2 ||
      bearBounceShortSetup ||
      (clampedRaw <= -2.0 && diSpread <= -3 && momSignal <= 0) ||
      overboughtRollConfirmation
  );

  const baseMinBuyRawThreshold = broadScreenerMode
    ? hasEquityMarketCtx ? 1.25 : 0.95
    : hasEquityMarketCtx ? 1.85 : 1.25;
  const minBuyRawThreshold = oversoldBounceConfirmation
    ? Math.min(baseMinBuyRawThreshold, 0.9)
    : baseMinBuyRawThreshold;
  const strictBuyContextAllowed =
    !bullRiskOffBlocked &&
    !bullAnyOverboughtBlocked &&
    !laggardRsAnyBlocked &&
    (!hasEquityMarketCtx ||
      uptrendPullbackSetup ||
      stockPullbackDip ||
      earlyTrendTurnSetup ||
      (volRating <= 5 &&
        atrPct <= 3.1 &&
        rsi <= 71 &&
        distEma200Atr >= -0.4 &&
        distEma200Atr <= 3.2 &&
        (htfBias !== 'BEARISH' || reversalOverride)));
  const broadBuyContextAllowed =
    (!bullRiskOffBlocked || localBullConfirmation) &&
    (!bullAnyOverboughtBlocked || localBullConfirmation) &&
    (!laggardRsAnyBlocked || localBullConfirmation || clampedRaw >= 2.5) &&
    (!hasEquityMarketCtx ||
      uptrendPullbackSetup ||
      stockPullbackDip ||
      earlyTrendTurnSetup ||
      (volRating <= 7 &&
        atrPct <= 5.5 &&
        rsi <= 78 &&
        distEma200Atr >= -1.2 &&
        distEma200Atr <= 4.8 &&
        (htfBias !== 'BEARISH' || reversalOverride || localBullConfirmation)));
  const buyContextAllowed = broadScreenerMode ? broadBuyContextAllowed : strictBuyContextAllowed;

  const anyVolCtrlBull = broadScreenerMode
    ? (!hasRealVolume || isDaytrade || volRating <= 7 || (volRating <= 8 && relVol >= 1.3 && adx >= 16))
    : volCtrlAnyBull;
  const anyVolCtrlBear = broadScreenerMode
    ? (!hasRealVolume || isDaytrade || volRating <= 7 || (volRating <= 8 && relVol >= 1.25 && adx >= 16))
    : volCtrlAnyBear;
  const anyBuyAdxAllowed = broadScreenerMode
    ? adx >= 15 || uptrendPullbackSetup || stockPullbackDip || oversoldBounceConfirmation ||
      ((row.brkUp || bbSqueeze || bullRevHits >= 2 || Boolean(structure?.inDemandZone)) && adx >= 13)
    : anyBuyAdxOk;
  const anySellAdxAllowed = broadScreenerMode
    ? adx >= 15 || bearBounceShortSetup || overboughtRollConfirmation ||
      ((row.brkDn || bbSqueeze || bearRevHits >= 2 || Boolean(structure?.inSupplyZone)) && adx >= 13)
    : anySellAdxOk;
  const anySellMacroAllowed = broadScreenerMode
    ? ((!bearRiskOnCounter && !bearAnySpyGuard && !sellMacroBlocked) || localBearConfirmation)
    : (!bearRiskOnCounter && !bearAnySpyGuard && !sellMacroBlocked);

  let finalScore = score;
  let signal: SignalType;
  if (
    uptrendPullbackSetup ||
    (score >= 3 && clampedRaw >= 2.75 && !bullRiskOffBlocked && !bullAnyOverboughtBlocked && !laggardRsAnyBlocked) ||
    (calmHighQualBull && (clampedRaw >= 2.55 || (earlyTrendTurnSetup && clampedRaw >= 2.0)))
  ) {
    if ((calmHighQualBull && !laggardRsStrongBlocked) || uptrendPullbackSetup) {
      signal = 'STRONG BUY';
      if (finalScore < 3) finalScore = 3;
    } else if (anyVolCtrlBull && anyBuyAdxAllowed && buyContextAllowed) {
      signal = 'BUY / BULLISH BIAS';
    } else {
      signal = 'NEUTRAL / WAIT';
      finalScore = 0;
    }
  } else if (
    (clampedRaw >= minBuyRawThreshold || earlyTrendTurnSetup || stockPullbackDip) &&
    (ema21CtrlBull || clampedRaw >= (broadScreenerMode ? 1.8 : 2.0) || stockPullbackDip || (broadScreenerMode && localBullConfirmation)) &&
    anyVolCtrlBull &&
    anyBuyAdxAllowed &&
    buyContextAllowed
  ) {
    signal = 'BUY / BULLISH BIAS';
    if ((earlyTrendTurnSetup || stockPullbackDip) && finalScore < 2) finalScore = 2;
  } else if (
    bearBounceShortSetup ||
    (score <= -3 && clampedRaw <= -2.5 && !bearRiskOnCounter && !bearAnySpyGuard) ||
    (highQualBear && clampedRaw <= -2.3)
  ) {
    if ((highQualBear && !sellStrongBlocked) || bearBounceShortSetup) {
      signal = 'STRONG SELL';
      if (finalScore > -3) finalScore = -3;
    } else if (anyVolCtrlBear && anySellAdxAllowed && anySellMacroAllowed) {
      signal = 'SELL / BEARISH BIAS';
    } else {
      signal = 'NEUTRAL / WAIT';
      finalScore = 0;
    }
  } else if (
    clampedRaw <= (broadScreenerMode ? (overboughtRollConfirmation ? -0.9 : -1.15) : -1.45) &&
    (ema21CtrlBear || clampedRaw <= (broadScreenerMode ? -1.8 : -2.1) || (broadScreenerMode && localBearConfirmation)) &&
    anyVolCtrlBear &&
    anySellAdxAllowed &&
    anySellMacroAllowed
  ) {
    signal = 'SELL / BEARISH BIAS';
  } else {
    signal = 'NEUTRAL / WAIT';
    finalScore = 0;
  }

  let conf = 36 + (alignedPillars / 5) * 38 - opposingPillars * 6;
  if (
    alphaContext?.market === 'stocks' &&
    alphaContext.marketContext?.regime === 'RISK_OFF' &&
    (signal === 'STRONG BUY' || signal === 'BUY / BULLISH BIAS' || finalScore > 0 || clampedRaw > 0.5)
  ) {
    if (!warnings.includes('Broad market in risk-off regime')) {
      warnings.push('Broad market in risk-off regime');
    }
  }
  if (adx >= 24) conf += 10;
  else if (adx >= 18) conf += 6;
  else conf -= 7;
  if (mtfAnalysis) conf -= Math.round(mtfAnalysis.confidencePenalty * 0.8);
  if ((finalScore > 0 && htfBias === 'BULLISH') || (finalScore < 0 && htfBias === 'BEARISH')) conf += 8;
  if (finalScore > 0 && volRating <= 5 && hasRealVolume) conf += 4;
  if (finalScore > 0 && donBullTrend) conf += 3;
  if (finalScore < 0 && donBearTrend) conf += 3;
  if (finalScore > 0 && fwSrBull) conf += 3;
  if (finalScore < 0 && fwSrBear) conf += 3;
  if (inFib && (inVa || structure?.inDemandZone || structure?.inSupplyZone)) conf += 5;
  if ((bbSqueeze || row.ttmSqueeze) && Math.abs(finalScore) >= 2) conf += 4;
  if (uptrendPullbackSetup && signal === 'STRONG BUY') {
    conf = Math.max(conf, marketWashoutDip ? 76 : 70);
  }
  if (bearBounceShortSetup && signal === 'STRONG SELL') {
    conf = Math.max(conf, 70);
  }
  conf -= nonMinorWarnCount * 5;
  if (finalScore === 0) conf = Math.min(conf, 48);

  const confidence = Math.round(Math.max(15, Math.min(95, conf)));
  const grade = classifyConvictionGrade(confidence, Math.abs(finalScore));

  const bullAlignedCount =
    (fwEntryBull ? 1 : 0) + (donBullTrend ? 1 : 0) + (fwSrBull ? 1 : 0) + (bullRevHits >= 2 ? 1 : 0);
  const bearAlignedCount =
    (fwEntryBear ? 1 : 0) + (donBearTrend ? 1 : 0) + (fwSrBear ? 1 : 0) + (bearRevHits >= 2 ? 1 : 0);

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
      alignedBull: donBullTrend,
      alignedBear: donBearTrend,
      scoreDelta: Number(fwTrendDelta.toFixed(2)),
      summary: donBullTrend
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
      summary:
        bullRevHits >= bearRevHits && bullRevHits >= 2
          ? `Bull ${bullRevHits}/4 (${bullRevList.join('+')})`
          : bearRevHits > bullRevHits && bearRevHits >= 2
          ? `Bear ${bearRevHits}/4 (${bearRevList.join('+')})`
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
    uptrendPullbackSetup,
    bearBounceShortSetup,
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
  absScore: number = 2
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
    const structSlCandidates = [swingLowPivot - (isSwing ? 0.45 : 0.25) * atr];
    if (vp && !vp.isTickEstimated && vp.VAL < price && price - vp.VAL <= (isSwing ? 3.5 : 2.0) * atr) {
      structSlCandidates.push(vp.VAL - 0.35 * atr);
    }
    if (isSwing && emaMid && emaMid < price && price - emaMid <= 3.5 * atr) {
      structSlCandidates.push(emaMid - 0.4 * atr);
    }
    if (!isSwing && vwap && vwap < price && price - vwap <= 1.8 * atr) {
      structSlCandidates.push(vwap - 0.3 * atr);
    }

    const rawStructSl = Math.min(...structSlCandidates);
    const minRiskDist = isSwing
      ? Math.max(1.75 * atr, market === 'forex' ? price * 0.0075 : price * 0.022)
      : Math.max(1.35 * atr, market === 'forex' ? price * 0.0035 : price * 0.0085);
    const maxRiskDist = isSwing
      ? Math.min(price * 0.08, Math.max(2.8 * atr, price * 0.036))
      : isHighVolDay
      ? Math.min(price * 0.14, Math.max(3.5 * atr, price * 0.048))
      : Math.min(price * 0.05, Math.max(2.4 * atr, price * 0.016));

    const minRiskSl = price - minRiskDist;
    const maxRiskSl = price - Math.max(minRiskDist, maxRiskDist);
    const stopLoss = Math.max(0.000001, Math.max(maxRiskSl, Math.min(minRiskSl, rawStructSl)));
    const risk = Math.max(atr * 0.6, price - stopLoss);

    const minRR = isSwing ? 2.15 + convBonus * 0.3 : 2.1;
    const minTp1 = price + minRR * risk;
    const tp1Candidates = [
      price + (isSwing ? 3.5 + convBonus * 0.8 : isHighVolDay ? 4.2 + convBonus : 2.7 + convBonus * 0.5) * atr,
    ];
    if (vp && !vp.isTickEstimated && vp.VAH > price + 1.4 * atr) tp1Candidates.push(vp.VAH);
    if (swingHighStruct > price + 1.4 * atr) tp1Candidates.push(swingHighStruct);
    if ((isSwing || isHighVolDay) && fibExt127Up > price + 1.8 * atr) tp1Candidates.push(fibExt127Up);

    const structTp1 = Math.max(...tp1Candidates);
    const maxTp1Cap = price + (isSwing ? 2.6 : isHighVolDay ? 3.5 : 2.6) * risk;
    const takeProfit = Math.max(minTp1, Math.min(maxTp1Cap, structTp1));

    const tp2Base = Math.max(
      takeProfit + (isSwing ? 1.2 : 1.1) * risk,
      price + (isSwing ? 3.4 : isHighVolDay ? 4.2 : 3.2) * risk
    );
    const takeProfit2 = isSwing
      ? Math.max(tp2Base, Math.min(price + 7.0 * risk, fibExt162Up))
      : isHighVolDay
      ? Math.max(tp2Base, Math.min(price + 7.5 * risk, Math.max(fibExt162Up, swingHighStruct)))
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
    const structSlCandidates = [swingHighPivot + (isSwing ? 0.45 : 0.25) * atr];
    if (vp && !vp.isTickEstimated && vp.VAH > price && vp.VAH - price <= (isSwing ? 3.5 : 2.0) * atr) {
      structSlCandidates.push(vp.VAH + 0.35 * atr);
    }
    if (isSwing && emaMid && emaMid > price && emaMid - price <= 3.5 * atr) {
      structSlCandidates.push(emaMid + 0.4 * atr);
    }
    if (!isSwing && vwap && vwap > price && vwap - price <= 1.8 * atr) {
      structSlCandidates.push(vwap + 0.3 * atr);
    }

    const rawStructSl = Math.max(...structSlCandidates);
    const minRiskDist = isSwing
      ? Math.max(1.75 * atr, market === 'forex' ? price * 0.0075 : price * 0.022)
      : Math.max(1.35 * atr, market === 'forex' ? price * 0.0035 : price * 0.0085);
    const maxRiskDist = isSwing
      ? Math.min(price * 0.08, Math.max(2.8 * atr, price * 0.036))
      : isHighVolDay
      ? Math.min(price * 0.14, Math.max(3.5 * atr, price * 0.048))
      : Math.min(price * 0.05, Math.max(2.4 * atr, price * 0.016));

    const minRiskSl = price + minRiskDist;
    const maxRiskSl = price + Math.max(minRiskDist, maxRiskDist);
    const stopLoss = Math.min(maxRiskSl, Math.max(minRiskSl, rawStructSl));
    const risk = Math.max(atr * 0.6, stopLoss - price);

    const minRR = isSwing ? 2.15 + convBonus * 0.3 : 2.1;
    const minTp1 = price - minRR * risk;
    const tp1Candidates = [
      price - (isSwing ? 3.5 + convBonus * 0.8 : isHighVolDay ? 4.2 + convBonus : 2.7 + convBonus * 0.5) * atr,
    ];
    if (vp && !vp.isTickEstimated && vp.VAL < price - 1.4 * atr) tp1Candidates.push(vp.VAL);
    if (swingLowStruct < price - 1.4 * atr) tp1Candidates.push(swingLowStruct);
    if ((isSwing || isHighVolDay) && fibExt127Dn < price - 1.8 * atr) tp1Candidates.push(fibExt127Dn);

    const shortFloorTp1 = price * 0.35;
    const shortFloorTp2 = price * 0.2;
    const structTp1 = Math.min(...tp1Candidates);
    const maxTp1Cap = Math.max(shortFloorTp1, price - (isSwing ? 2.6 : isHighVolDay ? 3.5 : 2.6) * risk);
    const takeProfit = Math.max(shortFloorTp1, Math.min(minTp1, Math.max(maxTp1Cap, structTp1)));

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
  mlMetrics: MLPredictionMetrics,
  orderExecution?: OrderExecutionRecommendation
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
    const signedProj =
      probabilities.expectedMovePct > 0
        ? `${isLong ? '+' : '-'}${probabilities.expectedMovePct}%`
        : tpPct !== null
        ? `${isLong ? '+' : '-'}${Math.abs(tpPct)}%`
        : 'volatility-calibrated move';
    const tpStr =
      tpPct !== null ? ` (TP1 ${isLong ? '+' : '-'}${Math.abs(tpPct)}%)` : '';
    void orderExecution;
    executionPlan = `${signal} (${dir} ${modeLabel}): entry zone ${formatPrice(entryZone.low)} – ${formatPrice(
      entryZone.high
    )} (last ${formatPrice(price)}). Projected move: ${signedProj}${tpStr}.`;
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
  market: MarketType
): { effectiveDays: number; targetBars: number } {
  const safeDays = Number.isFinite(holdDays) ? Math.max(0, Math.min(365, Math.round(holdDays))) : resolveDefaultHoldDays(timeframe);
  let effectiveDays: number;
  if (safeDays === 0) {
    // Intraday regular-session open->close omits overnight gap variance (~78% of close-to-close daily variance)
    effectiveDays = market === 'stocks' ? 0.78 : 0.75;
  } else if (market === 'crypto') {
    effectiveDays = safeDays;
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
      ? market === 'stocks'
        ? 2
        : 6
      : timeframe === '1h'
      ? market === 'stocks'
        ? 6.5
        : 24
      : timeframe === '30m'
      ? market === 'stocks'
        ? 13
        : 48
      : timeframe === '15m'
      ? market === 'stocks'
        ? 26
        : 96
      : timeframe === '5m'
      ? market === 'stocks'
        ? 78
        : 288
      : market === 'stocks'
      ? 390
      : 1440;

  return {
    effectiveDays,
    targetBars: Math.max(1, effectiveDays * barsPerDay),
  };
}

/**
 * Strictly causal horizon-calibrated expected move magnitude (%).
 * Blends EWMA close-to-close realized volatility with empirical volatility-normalized
 * historical forward returns over the exact holding horizon (`0..lastIdx` only).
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

  // Rolling 14-bar local volatility for regime-normalizing historical forward returns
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
  // Half-normal expected magnitude E[|Z|] = sqrt(2/pi) ≈ 0.7979
  const analyticAbsPct = 0.7979 * sigmaBlendBarPct * Math.sqrt(targetBars);

  // 2. Causal empirical forward move calibration at sampleH bars (<= lastIdx)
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
      const cH = candles[i + sampleH].close;
      if (!(c0 > 0) || !(cH > 0)) continue;
      const fwdAbsPct = Math.abs(((cH - c0) / c0) * 100);
      const localVol = Math.max(barVols[i] || sigmaBlendBarPct, sigmaBlendBarPct * 0.35, 1e-4);
      const volRatio = Math.max(0.55, Math.min(1.85, sigmaBlendBarPct / localVol));
      const normAbs = fwdAbsPct * volRatio;
      const w = Math.exp((-Math.LN2 * (endSampleIdx - i)) / 70);
      samples.push({ val: normAbs, w });
      wSum += w;
      weightedMean += w * normAbs;
    }

    if (samples.length >= 10 && wSum > 0) {
      weightedMean /= wSum;
      samples.sort((a, b) => a.val - b.val);
      // Weighted median & 10% upper-trimmed mean reduce sensitivity to earnings/gap outliers
      let cumW = 0;
      let weightedMedian = weightedMean;
      let trimW = 0;
      let trimSum = 0;
      for (const s of samples) {
        const prevCum = cumW;
        cumW += s.w / wSum;
        if (prevCum < 0.5 && cumW >= 0.5) {
          weightedMedian = s.val;
        }
        if (cumW <= 0.90) {
          trimW += s.w;
          trimSum += s.w * s.val;
        }
      }
      const trimmedMean = trimW > 0 ? trimSum / trimW : weightedMean;
      const typicalSampleMove = 0.6 * trimmedMean + 0.4 * weightedMedian;
      const scaleExp = targetBars > 60 ? 0.48 : 0.5;
      empiricalScaledAbsPct = typicalSampleMove * Math.pow(targetBars / sampleH, scaleExp);
    }
  }

  const baseAbsPct = 0.58 * empiricalScaledAbsPct + 0.42 * analyticAbsPct;
  // Mild trend efficiency multiplier: persistent trending assets follow through slightly farther than choppy ranges
  const erBoost = 1 + Math.max(-0.08, Math.min(0.14, (efficiencyRatio - 0.32) * 0.35));
  const minFloor = market === 'forex' ? 0.15 : 0.35;
  return Number(Math.max(minFloor, baseAbsPct * erBoost).toFixed(2));
}

export interface ScreenerFastGateOptions {
  wantedCalls?: Set<SignalType>;
  minConfidence?: number;
  minWinRate?: number;
  minAbsScore?: number;
  precisionMode?: 'standard' | 'sniper';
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
  bestTargetPct: number;
  initialSlPct: number | null;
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
  const a5 = 2 / 6, a9 = 2 / 10, a12 = 2 / 13, a20 = 2 / 21, a21 = 2 / 22, a26 = 2 / 27, a50 = 2 / 51, a100 = 2 / 101, a200 = 2 / 201, aSig9 = 2 / 10;
  const w10 = 1 / 10, w14 = 1 / 14;
  const macdWarmup = Math.min(n - 1, CFG.MACD_SLOW - 1);
  const adxStart = Math.min(CFG.ADX_LEN, n - 1);

  const c0 = candles[0].close;
  let s5 = 0, s9 = 0, s12 = 0, s20 = 0, s21 = 0, s26 = 0, s50 = 0, s100 = 0, s200 = 0;
  let e5 = c0, e9 = c0, e12 = c0, e20 = c0, e21 = c0, e26 = c0, e50 = c0, e100 = c0, e200 = c0;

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

  // Rolling VWAP scalar ring buffer matching calculateRollingVWAP exact arithmetic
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
  let pVwap: number | undefined, lVwap: number | undefined;

  for (let i = 0; i < n; i++) {
    const bar = candles[i];
    const close = bar.close;
    const high = bar.high;
    const low = bar.low;

    // EMAs
    if (i < 5) { s5 += close; e5 = s5 / (i + 1); } else { e5 = a5 * close + (1 - a5) * e5; }
    if (i < 9) { s9 += close; e9 = s9 / (i + 1); } else { e9 = a9 * close + (1 - a9) * e9; }
    if (i < 12) { s12 += close; e12 = s12 / (i + 1); } else { e12 = a12 * close + (1 - a12) * e12; }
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

    // Rolling VWAP
    const typical = (high + low + close) / 3;
    const vwapVol = hasAnyVol ? Math.max(0, bar.volume) : 1;
    const pv = typical * vwapVol;
    const slot = i % CFG.VWAP_LEN;
    if (i >= CFG.VWAP_LEN) {
      vwapPvSum -= vwapRingPv[slot];
      vwapVSum -= vwapRingV[slot];
    }
    vwapRingPv[slot] = pv;
    vwapRingV[slot] = vwapVol;
    vwapPvSum += pv;
    vwapVSum += vwapVol;
    const curVwap = vwapVSum > 0 ? vwapPvSum / vwapVSum : close;

    if (i === prevIdx) {
      pEma9 = e9; pEma20 = e20; pEmaFast = e21; pEmaMid = e50; pEmaSlow = e200;
      pAtr10 = atr10Val; pAtr14 = atr14Val;
      pStBull = stDir; pStLine = stDir ? stLower : stUpper;
      pAdx = curAdx; pDiP = curDiPlus; pDiM = curDiMinus;
      pObv = obvCur; pObvEma = obvEmaVal;
      pMacd = curMacd; pMacdSig = macdSigVal; pMacdHist = curHist;
      pVwap = curVwap;
    } else if (i === lastIdx) {
      lEma5 = e5; lEma9 = e9; lEma20 = e20; lEmaFast = e21; lEmaMid = e50; lEma100 = e100; lEmaSlow = e200;
      lAtr10 = atr10Val; lAtr14 = atr14Val;
      lStBull = stDir; lStLine = stDir ? stLower : stUpper;
      lAdx = curAdx; lDiP = curDiPlus; lDiM = curDiMinus;
      lObv = obvCur; lObvEma = obvEmaVal;
      lMacd = curMacd; lMacdSig = macdSigVal; lMacdHist = curHist;
      lVwap = curVwap;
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
  isSniper: boolean,
  targetProfitPct: number,
  maxRiskPct: number
): boolean {
  if (wantedCalls && !wantedCalls.has(ev.signal)) return false;
  return passesPrecisionFilter(ev, {
    minConfidence,
    minWinRate,
    minAbsScore,
    precisionMode: isSniper ? 'sniper' : 'standard',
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
  isSniper: boolean,
  targetProfitPct: number,
  maxRiskPct: number
): boolean {
  if (isSniper && !g.isValid) return true;
  if (isSniper && market === 'stocks' && g.avgDollarVol > 0 && g.avgDollarVol < 250_000) return true;
  if (
    isSniper &&
    ((g.lastAdx < SNIPER_MIN_ADX || g.coarseRegime === 'CHOPPY / RANGE') &&
      !(
        g.lastAdx >= 17 &&
        (g.detailedRegime === 'BREAKOUT EXPANSION' || g.detailedRegime === 'TREND REVERSAL')
      ))
  ) {
    return true;
  }
  if (isSniper) {
    if (g.preSignal === 'NEUTRAL / WAIT' || g.preAbsScore < minAbsScore) return true;
    if (!g.htfAligned || (g.htfBias === 'NEUTRAL' && !g.validatedReversalAllowed)) return true;
    if (wantedCalls) {
      const canMatchWanted =
        wantedCalls.has(g.preSignal) ||
        (g.preSignal === 'STRONG BUY' && wantedCalls.has('BUY / BULLISH BIAS')) ||
        (g.preSignal === 'STRONG SELL' && wantedCalls.has('SELL / BEARISH BIAS'));
      if (!canMatchWanted) return true;
    }
  } else if (wantedCalls && !wantedCalls.has('NEUTRAL / WAIT')) {
    const canMatchWanted =
      wantedCalls.has(g.preSignal) ||
      (g.preSignal === 'STRONG BUY' && wantedCalls.has('BUY / BULLISH BIAS')) ||
      (g.preSignal === 'STRONG SELL' && wantedCalls.has('SELL / BEARISH BIAS'));
    if (!canMatchWanted) return true;
  }
  if (isSniper && g.initialRiskReward < SNIPER_MIN_RR) return true;
  if (
    maxRiskPct > 0 &&
    (g.initialSlPct === null || !Number.isFinite(g.initialSlPct) || g.initialSlPct <= 0 || g.initialSlPct > maxRiskPct)
  ) {
    return true;
  }
  // Standard mode keeps candidates with advisory-quality failures; only critical traps are cached as rejects.
  if (isSniper && g.preFalsePassed === false) return true;
  if (!isSniper && g.preCriticalFalse) return true;
  if (isSniper && g.preHardWarnings) return true;
  void minWinRate;
  return false;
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
  const precisionMode = fastGates?.precisionMode ?? 'sniper';
  const isSniper = isScreener && precisionMode === 'sniper';
  const wantedCalls = fastGates?.wantedCalls;
  const minConfidence = fastGates?.minConfidence ?? 0;
  const minWinRate = fastGates?.minWinRate ?? (isSniper ? DEFAULT_MIN_WIN_RATE : 0);
  const minAbsScore = fastGates?.minAbsScore ?? 3;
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
    const flagTag = `${flags.enableRelativeStrength ? 1 : 0}${flags.enableMarketRegimeGate ? 1 : 0}${flags.enable52wAndMomentum12_1 ? 1 : 0}:b${isScreener && !isSniper ? 1 : 0}`;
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
            isSniper,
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
            isSniper,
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

  if (isSniper && !validated.report.isValid) {
    return null;
  }

  // In Screener mode, pre-check equity dollar volume cheaply in O(20) before any full indicator pass
  let screenerVolMaLast: number | undefined;
  if (isScreener) {
    screenerVolMaLast = computeTailVolAt(candles, lastIdx).volMa;
    if (isSniper && market === 'stocks' && screenerVolMaLast !== undefined && screenerVolMaLast > 0) {
      if (price * screenerVolMaLast * barsPerDay < 250_000) {
        return null;
      }
    }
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
    const lastPattern = detectCandlestickPatternAt(candles, lastIdx);
    const patterns = isScreener ? null : detectCandlestickPatterns(candles);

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
        patterns: patterns ? patterns[i] : i === lastIdx ? lastPattern : EMPTY_PATTERN,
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

  if (isSniper && market === 'stocks' && lastVolMa !== undefined && lastVolMa > 0) {
    if (price * lastVolMa * barsPerDay < 250_000) {
      return null;
    }
  }

  const lastAtr = lastRow.atr ?? Math.max(lastRow.high - lastRow.low, price * 0.01);
  const lastRsi = lastRow.rsi ?? 50;
  const lastAdx = lastRow.adx ?? 20;
  const lastRelVol = lastRow.relVol ?? 1;
  const bbSqueeze = lastRow.ttmSqueeze ?? false;
  const divergence = detectRSIDivergence(candles, tailRsiSeries, lastIdx, 35);
  const efficiencyRatio = calculateEfficiencyRatioCandles(candles, lastIdx, 10);

  const fib = calculateFibonacci(candles, CFG.FIB_LOOKBACK);
  const vp = calculateVolumeProfile(candles, CFG.VP_LOOKBACK, CFG.VP_BINS);
  const marketStructure: MarketStructureAnalysis = analyzeMarketStructureAt(
    candles,
    lastIdx,
    lastAtr,
    100,
    hasRealVolume,
    lastRelVol
  );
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
  const mtf: MTFAnalysis = analyzeMultiTimeframe(
    candles,
    timeframe,
    market,
    externalMtfFeeds,
    marketStructure,
    divergence
  );
  const htfBias = mtf.macroBias;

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

  const avgDollarVol =
    market === 'stocks' && lastVolMa !== undefined && lastVolMa > 0 ? price * lastVolMa * barsPerDay : 0;

  const savePreGateCache = (
    snapSignal: SignalType,
    snapScore: number,
    htfAlignedVal: boolean,
    rr: number,
    bestTp: number,
    initialSlPct: number | null,
    preFalsePassed: boolean | null,
    preHardWarnings: boolean,
    preCriticalFalse: boolean = false
  ) => {
    if (!screenerCacheKey || rawCandles.length < 30 || cachedEntry?.preGate) return;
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
        preFalsePassed,
        preCriticalFalse,
        preHardWarnings,
      },
    });
  };

  // Early lossless Sniper check before ML & Backtest if regime clearly fails Sniper criteria
  if (
    isSniper &&
    ((lastAdx < SNIPER_MIN_ADX || regimeAnalysis.coarseRegime === 'CHOPPY / RANGE') &&
      !(
        lastAdx >= 17 &&
        (regimeAnalysis.detailedRegime === 'BREAKOUT EXPANSION' ||
          regimeAnalysis.detailedRegime === 'TREND REVERSAL')
      ))
  ) {
    return null;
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

  // Rule/Structure snapshot (orthogonal ML features deferred until after early pruning)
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
      broadScreenerMode: isScreener && !isSniper,
    }
  );
  const effectiveSetupType =
    snap.uptrendPullbackSetup || snap.bearBounceShortSetup ? 'PULLBACK' : setupType;

  const htfAligned =
    (snap.score > 0 && htfBias === 'BULLISH') ||
    (snap.score < 0 && htfBias === 'BEARISH') ||
    htfBias === 'NEUTRAL' ||
    mtf.validatedReversalAllowed;

  if (isSniper) {
    if (snap.signal === 'NEUTRAL / WAIT' || Math.abs(snap.score) < minAbsScore) {
      savePreGateCache(snap.signal, snap.score, htfAligned, 0, 0, null, null, false);
      return null;
    }
    if (!htfAligned || (htfBias === 'NEUTRAL' && !mtf.validatedReversalAllowed)) {
      savePreGateCache(snap.signal, snap.score, htfAligned, 0, 0, null, null, false);
      return null;
    }
    if (wantedCalls) {
      const canMatchWanted =
        wantedCalls.has(snap.signal) ||
        (snap.signal === 'STRONG BUY' && wantedCalls.has('BUY / BULLISH BIAS')) ||
        (snap.signal === 'STRONG SELL' && wantedCalls.has('SELL / BEARISH BIAS'));
      if (!canMatchWanted) {
        savePreGateCache(snap.signal, snap.score, htfAligned, 0, 0, null, null, false);
        return null;
      }
    }
  } else if (isScreener && wantedCalls && !wantedCalls.has('NEUTRAL / WAIT')) {
    const canMatchWanted =
      wantedCalls.has(snap.signal) ||
      (snap.signal === 'STRONG BUY' && wantedCalls.has('BUY / BULLISH BIAS')) ||
      (snap.signal === 'STRONG SELL' && wantedCalls.has('SELL / BEARISH BIAS'));
    if (!canMatchWanted) {
      savePreGateCache(snap.signal, snap.score, htfAligned, 0, 0, null, null, false);
      return null;
    }
  }

  // Structural Trade Plan (computed for candidate signal so false-signal filter checks real R:R & targets)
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
    Math.abs(snap.score)
  );

  const initialRR = initialPlan.riskReward ?? 0;
  const bestTargetPct = Math.max(initialPlan.tpPct ?? 0, initialPlan.tp2Pct ?? 0);
  const initialSlPct = initialPlan.slPct;

  if (isSniper && initialRR < 1.8) {
    savePreGateCache(snap.signal, snap.score, htfAligned, initialRR, bestTargetPct, initialSlPct, null, false);
    return null;
  }
  if (
    maxRiskPct > 0 &&
    (initialSlPct === null || !Number.isFinite(initialSlPct) || initialSlPct <= 0 || initialSlPct > maxRiskPct)
  ) {
    savePreGateCache(snap.signal, snap.score, htfAligned, initialRR, bestTargetPct, initialSlPct, null, false);
    return null;
  }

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

  // Compute Orthogonal Feature Vector only for candidates surviving early signal/R:R/risk pruning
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

  // Early lossless False-Signal check before allocating full indicatorRows or running ML/Backtest.
  // Use expectedMovePct: 999 so early pruning only checks ML-independent rules (1-6) and never prematurely
  // rejects setups whose ML-calibrated expectedMovePct could satisfy rule 7.
  if (isScreener && snap.signal !== 'NEUTRAL / WAIT' && (isSniper || (wantedCalls && !wantedCalls.has('NEUTRAL / WAIT')))) {
    const preFalseReport = evaluateFalseSignalFilter({
      signal: snap.signal,
      row: lastRow,
      prevRow,
      regime: regimeAnalysis,
      structure: marketStructure,
      mtf,
      dataIntegrity: validated.report,
      market,
      tradeStyle,
      riskReward: initialPlan.riskReward,
      tpPct: initialPlan.tpPct,
      expectedMovePct: 999,
      trendFeature: ortho.features[0],
      momentumFeature: ortho.features[2],
      volumeFeature: ortho.features[3],
      setupType: effectiveSetupType,
      revBullHits: snap.framework.trendReversal.bullComponents,
      revBearHits: snap.framework.trendReversal.bearComponents,
      uptrendPullbackSetup: snap.uptrendPullbackSetup,
      bearBounceShortSetup: snap.bearBounceShortSetup,
      marketContext,
      broadScreenerMode: isScreener && !isSniper,
    });
    const hardPreWarn = hasHardRiskWarnings([...snap.warnings, ...preFalseReport.cautionFlags], preFalseReport);
    const criticalPreRejection = hasCriticalFalseSignalRejection(preFalseReport);
    if (!preFalseReport.passed && (isSniper || criticalPreRejection)) {
      savePreGateCache(snap.signal, snap.score, htfAligned, initialRR, bestTargetPct, initialSlPct, false, hardPreWarn, criticalPreRejection);
      return null;
    }
    if (isSniper && hardPreWarn) {
      savePreGateCache(snap.signal, snap.score, htfAligned, initialRR, bestTargetPct, initialSlPct, true, true);
      return null;
    }
  }

  // Now materialize full indicatorRows & series history lazily ONLY for surviving Screener candidates
  if (isScreener) {
    buildFullSeriesAndRows(lastVolMa);
  }

  // Causal Walk-Forward ML Ensemble & OOS Probability Calibration
  const { mlMetrics, probabilities } = runWalkForwardMLPredictor(
    lastIdx,
    indicatorRows,
    candles,
    ortho,
    hasRealVolume,
    market,
    candidateExpectedAbsPct,
    flags.enable52wAndMomentum12_1
  );

  if (
    effectiveHoldDays <= 21 &&
    initialPlan.tpPct !== null &&
    initialPlan.tpPct > 0 &&
    probabilities.expectedMovePct > initialPlan.tpPct
  ) {
    probabilities.expectedMovePct = Number(initialPlan.tpPct.toFixed(2));
  }

  // A model can abstain (NO TRADE) while the rule engine still has a valid
  // directional setup. Keep the model's directional expected return at zero,
  // but retain a separate, cost-adjusted volatility baseline for the UI.
  // This avoids displaying "-" without pretending the ML model confirmed direction.
  const fallbackGrossMovePct =
    effectiveHoldDays <= 21 && initialPlan.tpPct !== null && initialPlan.tpPct > 0
      ? Math.min(candidateExpectedAbsPct, initialPlan.tpPct)
      : candidateExpectedAbsPct;
  const fallbackProjectedMovePct = Number(
    Math.max(0, fallbackGrossMovePct - getRoundTripTransactionCostPct(market)).toFixed(2)
  );

  // Dedicated False-Signal Filtering & Entry Timing Validation
  const falseSignalReport: FalseSignalReport = evaluateFalseSignalFilter({
    signal: snap.signal,
    row: lastRow,
    prevRow,
    regime: regimeAnalysis,
    structure: marketStructure,
    mtf,
    dataIntegrity: validated.report,
    market,
    tradeStyle,
    riskReward: initialPlan.riskReward,
    tpPct: initialPlan.tpPct,
    expectedMovePct: probabilities.expectedMovePct > 0 ? probabilities.expectedMovePct : fallbackProjectedMovePct,
    trendFeature: ortho.features[0],
    momentumFeature: ortho.features[2],
    volumeFeature: ortho.features[3],
    setupType: effectiveSetupType,
    revBullHits: snap.framework.trendReversal.bullComponents,
    revBearHits: snap.framework.trendReversal.bearComponents,
    uptrendPullbackSetup: snap.uptrendPullbackSetup,
    bearBounceShortSetup: snap.bearBounceShortSetup,
    marketContext,
    broadScreenerMode: isScreener && !isSniper,
  });

  if (falseSignalReport.cautionFlags.length > 0) {
    for (const c of falseSignalReport.cautionFlags) {
      if (!snap.warnings.includes(c)) snap.warnings.push(c);
    }
  }

  // Critical traps block a setup. Softer quality failures remain visible as warnings in
  // Analysis and Standard Screener mode so the ranking can surface early opportunities.
  const criticalFalseRejection = hasCriticalFalseSignalRejection(falseSignalReport);
  if (!falseSignalReport.passed) {
    for (const reason of falseSignalReport.rejectionReasons) {
      if (!snap.warnings.includes(reason)) snap.warnings.push(reason);
    }
  }
  if (criticalFalseRejection) {
    if (snap.signal !== 'NEUTRAL / WAIT') {
      snap.signal = 'NEUTRAL / WAIT';
      snap.score = 0;
    }
    probabilities.predictedDirection = 'NO TRADE';
    probabilities.expectedMovePct = 0;
  } else if (
    mlMetrics.enabled &&
    mlMetrics.oosSamples >= 15 &&
    snap.signal !== 'NEUTRAL / WAIT' &&
    !snap.uptrendPullbackSetup &&
    !snap.bearBounceShortSetup
  ) {
    const mlDir = probabilities.predictedDirection;
    const ruleIsBuy = snap.score > 0;
    const ruleIsSell = snap.score < 0;
    const absSnapScore = Math.abs(snap.score);
    const isStrongSignal = snap.signal === 'STRONG BUY' || snap.signal === 'STRONG SELL';
    const standardScreenerMode = isScreener && !isSniper;
    const mlNeutralThreshold = standardScreenerMode
      ? isStrongSignal ? 66 : 70
      : isStrongSignal ? 48 : 56;
    const mlStronglyNeutral =
      mlDir === 'NO TRADE' &&
      (probabilities.noTradeProbability >= mlNeutralThreshold ||
        (!standardScreenerMode && isStrongSignal &&
          probabilities.noTradeProbability >= Math.max(probabilities.buyProbability, probabilities.sellProbability)));
    const mlOpposeMargin = standardScreenerMode
      ? isStrongSignal ? 20 : 18
      : isStrongSignal ? 8 : 12;
    const mlMinAccuracy = standardScreenerMode ? 56 : 50;
    const mlOpposesDirection =
      mlMetrics.oosAccuracy >= mlMinAccuracy &&
      ((absSnapScore < 4 &&
        ((ruleIsBuy &&
          mlDir === 'SELL' &&
          probabilities.sellProbability >= probabilities.buyProbability + mlOpposeMargin) ||
          (ruleIsSell &&
            mlDir === 'BUY' &&
            probabilities.buyProbability >= probabilities.sellProbability + mlOpposeMargin))) ||
        (absSnapScore >= 4 &&
          mlMetrics.oosAccuracy >= (standardScreenerMode ? 60 : 54) &&
          ((ruleIsBuy &&
            mlDir === 'SELL' &&
            probabilities.sellProbability >= probabilities.buyProbability + (standardScreenerMode ? 22 : 14)) ||
            (ruleIsSell &&
              mlDir === 'BUY' &&
              probabilities.buyProbability >= probabilities.sellProbability + (standardScreenerMode ? 22 : 14)))));

    if (mlStronglyNeutral) {
      snap.signal = 'NEUTRAL / WAIT';
      snap.score = 0;
      probabilities.predictedDirection = 'NO TRADE';
      probabilities.expectedMovePct = 0;
      snap.warnings.push(
        `Walk-forward ML calibrated ${probabilities.noTradeProbability}% NO TRADE probability`
      );
    } else if (mlOpposesDirection) {
      snap.signal = 'NEUTRAL / WAIT';
      snap.score = 0;
      probabilities.predictedDirection = 'NO TRADE';
      probabilities.expectedMovePct = 0;
      snap.warnings.push(
        `Walk-forward ML leans ${mlDir} against rule bias — setup withheld for consistency`
      );
    }
  }
  if (snap.signal === 'NEUTRAL / WAIT') {
    snap.score = 0;
    probabilities.predictedDirection = 'NO TRADE';
    probabilities.expectedMovePct = 0;
  }

  // Realistic Institutional Causal Backtest (with Spread + Fees + Slippage + OOS Parameter Optimizer)
  // Notice we finish building & caching full EvaluationResult before final gate return on Screener survivors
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

  // Causal historical backtest quality filter: keep Tier-2 BUY/SELL BIAS unless edge is clearly losing
  if (
    market === 'stocks' &&
    tradeStyle !== 'daytrade' &&
    snap.signal !== 'NEUTRAL / WAIT' &&
    !snap.uptrendPullbackSetup &&
    !snap.bearBounceShortSetup &&
    backtestResult.tradesCount >= 8
  ) {
    const isStrongSig = snap.signal === 'STRONG BUY' || snap.signal === 'STRONG SELL';
    const expectancyIsNegative = (backtestResult.expectancyPct ?? 0) <= 0;
    const expectancyIsStatisticallyWeak = (backtestResult.expectancyTStat ?? 0) <= -0.5;
    const strongBtFail =
      backtestResult.profitFactor < 1.15 ||
      (backtestResult.winRate < 45 && expectancyIsNegative);
    // A few noisy trades must not veto an otherwise valid setup. Only block a
    // persistent, clearly negative historical edge after a more useful sample.
    const severeBtFail =
      backtestResult.tradesCount >= 8 &&
      backtestResult.profitFactor < 0.85 &&
      expectancyIsNegative &&
      expectancyIsStatisticallyWeak;

    if (severeBtFail) {
      snap.signal = 'NEUTRAL / WAIT';
      snap.score = 0;
      probabilities.predictedDirection = 'NO TRADE';
      probabilities.expectedMovePct = 0;
      snap.warnings.push(`Setup withheld: negative historical backtest edge (PF ${backtestResult.profitFactor}, ${backtestResult.winRate}% WR)`);
    } else if (isStrongSig && strongBtFail) {
      snap.signal = snap.signal === 'STRONG BUY' ? 'BUY / BULLISH BIAS' : 'SELL / BEARISH BIAS';
      snap.score = snap.score > 0 ? Math.min(2, snap.score) : Math.max(-2, snap.score);
      snap.warnings.push(`Downgraded from STRONG: modest backtest edge (PF ${backtestResult.profitFactor}, ${backtestResult.winRate}% WR)`);
    }
  }

  // Re-align trade plan if signal was filtered down to NEUTRAL / WAIT
  const plan =
    snap.signal === 'NEUTRAL / WAIT'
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
      : initialPlan;

  // Calibrate Final Confidence (distinct from win probability: combines pillar reliability + ML directional edge + entry quality)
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

  let finalConfidence = snap.signal === 'NEUTRAL / WAIT'
    ? Math.min(48, Math.round(0.6 * snap.confidence + 0.4 * probabilities.noTradeProbability))
    : Math.round(0.58 * snap.confidence + 0.27 * mlDirectionalConviction + 0.15 * falseSignalReport.entryQualityScore);

  if (mlMetrics.enabled && mlMetrics.overfitRisk === 'HIGH') {
    if (!snap.uptrendPullbackSetup && !snap.bearBounceShortSetup) {
      finalConfidence = Math.max(20, finalConfidence - 10);
    }
    snap.warnings.push(`Elevated ML overfitting gap (${mlMetrics.overfittingGap}% IS-OOS)`);
  }
  if (mlMetrics.enabled && mlMetrics.oosSamples >= 20 && snap.signal !== 'NEUTRAL / WAIT') {
    const mlAgrees =
      (snap.score > 0 && probabilities.predictedDirection === 'BUY') ||
      (snap.score < 0 && probabilities.predictedDirection === 'SELL');
    const mlOpposes =
      (snap.score > 0 &&
        probabilities.predictedDirection === 'SELL' &&
        probabilities.sellProbability >= probabilities.buyProbability + 10) ||
      (snap.score < 0 &&
        probabilities.predictedDirection === 'BUY' &&
        probabilities.buyProbability >= probabilities.sellProbability + 10);
    if (mlAgrees && mlMetrics.oosAccuracy >= 60 && mlMetrics.brierScore <= 0.22) {
      finalConfidence = Math.min(95, finalConfidence + 4);
    } else if (mlOpposes && mlMetrics.oosAccuracy >= 56) {
      finalConfidence = Math.max(20, finalConfidence - 4);
      snap.warnings.push(
        `ML Walk-Forward model leans ${probabilities.predictedDirection} (${mlMetrics.oosAccuracy}% OOS)`
      );
    }
  }
  if (backtestResult.tradesCount >= 8) {
    if (backtestResult.winRate >= 58 && backtestResult.profitFactor >= 1.5 && (backtestResult.expectancyPct ?? 0) > 0) {
      finalConfidence = Math.min(95, finalConfidence + 4);
    }
  }

  // Forming live candle notice (does not fabricate confidence, informs operator honestly)
  if (validated.report.isFormingBar && (lastRow.brkUp || lastRow.brkDn)) {
    snap.warnings.push('Live candle still forming — await bar close for final breakout confirmation');
  }

  // Thin dollar-liquidity guard for equities
  if (market === 'stocks' && lastVolMa !== undefined && lastVolMa > 0) {
    if (avgDollarVol < 250_000) {
      snap.warnings.push(
        `Thin liquidity ($${Math.max(1, Math.round(avgDollarVol / 1000))}k/day avg dollar vol) — elevated slippage risk`
      );
      finalConfidence = Math.max(20, finalConfidence - 14);
      if (avgDollarVol < 150_000) {
        if (snap.signal === 'STRONG BUY') snap.signal = 'BUY / BULLISH BIAS';
        if (snap.signal === 'STRONG SELL') snap.signal = 'SELL / BEARISH BIAS';
      }
    }
  }

  finalConfidence = Math.round(Math.max(15, Math.min(95, finalConfidence)));

  const absScoreFinal = Math.abs(snap.score);
  const confFloorForStrong = absScoreFinal >= 4 ? 52 : 56;
  if (
    finalConfidence < confFloorForStrong &&
    !snap.uptrendPullbackSetup &&
    !snap.bearBounceShortSetup &&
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

  const orderExecution = computeOrderExecution({
    price,
    atr: lastAtr,
    signal: snap.signal,
    setupType: effectiveSetupType,
    tradeStyle,
    market,
    entryZone: plan.entryZone,
    takeProfit: plan.takeProfit,
    stopLoss: plan.stopLoss,
    emaFast: lastRow.emaFast,
    vwap: lastRow.vwap,
    entryTimingLabel: falseSignalReport.entryTimingLabel,
    entryConfluence,
    relVol: Number(lastRelVol.toFixed(2)),
    bbSqueeze,
    volatilityRating: regimeAnalysis.volatilityRating,
    fib,
    vp,
    lastCandle: lastRow,
  });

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
    mlMetrics,
    orderExecution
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
    setupType: effectiveSetupType,
    adx: Number(lastAdx.toFixed(1)),
    htfBias,
    htfAligned,
    mtf,
    marketStructure,
    probabilities,
    projectedMovePct: fallbackProjectedMovePct,
    mlMetrics,
    falseSignalReport,
    dataIntegrity: validated.report,
    orderExecution,
    framework: snap.framework,
    relVol: Number(lastRelVol.toFixed(2)),
    bbSqueeze,
    divergence,
    rsi: lastRsi,
    atr: lastAtr,
    volatilityRating: regimeAnalysis.volatilityRating,
    volatilityLabel: regimeAnalysis.volatilityLabel,
    vwap: lastRow.vwap,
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
      isSniper,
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