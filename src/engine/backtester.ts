import {
  BacktestResult,
  ConfidenceCalibrationBucket,
  IndicatorAttributionBreakdown,
  MarketType,
  OHLCV,
  RegimePerformanceBreakdown,
  SignalType,
  SignalTypePerformanceBreakdown,
  TradeStyle,
} from '../types/market';
import { getRoundTripTransactionCostPct } from './falseSignalFilter';
import { buildConfidenceCalibrationReport, CalibrationObservation } from './calibrationEngine';

export interface BacktestSeriesInput {
  candles: OHLCV[];
  emaFastSeries: (number | undefined)[];
  emaMidSeries: (number | undefined)[];
  emaSlowSeries: (number | undefined)[];
  rsiSeries: (number | undefined)[];
  atrSeries: (number | undefined)[];
  adxSeries: (number | undefined)[];
  diPlusSeries: (number | undefined)[];
  diMinusSeries: (number | undefined)[];
  macdLine: (number | undefined)[];
  signalLine: (number | undefined)[];
  obv: number[];
  obvEma: (number | undefined)[];
  vwapSeries: (number | undefined)[] | null;
  supertrendBullSeries?: (boolean | undefined)[];
}

interface SimConfig {
  minAdx: number;
  slAtrMult: number;
  tpAtrMult: number;
  rsiLow: number;
  rsiHigh: number;
  maxHoldBars: number;
  minEr: number;
}

interface CompletedTrade {
  netRet: number;
  grossRet: number;
  realizedR: number;
  regime: string;
  signalType: SignalType;
  projectedMovePct: number;
  actualMovePct: number;
  signalConfidencePct: number;
  orderStyle: 'MARKET' | 'LIMIT';
  indicatorVotes: {
    trendAligned: boolean;
    momentumAligned: boolean;
    volumeAligned: boolean;
    supertrendAligned: boolean;
  };
}

/**
 * Simulates whether a pullback limit order touches and fills cleanly inside a bar
 * without immediately blowing past Stop Loss (when provided).
 */
export function simulateLimitOrderTouch(
  bar: Pick<OHLCV, 'open' | 'high' | 'low'>,
  side: 'long' | 'short',
  limitPrice: number
): { filled: boolean; fillPrice: number | null } {
  if (!Number.isFinite(limitPrice) || limitPrice <= 0) {
    return { filled: false, fillPrice: null };
  }
  if (side === 'long') {
    if (bar.low <= limitPrice) {
      return { filled: true, fillPrice: Math.min(bar.open, limitPrice) };
    }
    return { filled: false, fillPrice: null };
  } else {
    if (bar.high >= limitPrice) {
      return { filled: true, fillPrice: Math.max(bar.open, limitPrice) };
    }
    return { filled: false, fillPrice: null };
  }
}

/** Minimum closed trades before an in-sample parameter set may be ranked at all. */
const MIN_OPT_TRADES_IN_SAMPLE = 3;
/** Minimum out-of-sample trades before a tuned config may replace the baseline. */
const MIN_OOS_TRADES_TO_ADOPT = 3;
const Z_80 = 1.2816;

/**
 * Wilson score lower bound for a binomial proportion. Unlike the raw win rate, it shrinks small
 * samples: 5/5 wins gives ~0.72, 50/50 gives ~0.96.
 */
export function wilsonLowerBound(wins: number, n: number, z: number = Z_80): number {
  if (n <= 0) return 0;
  const p = Math.min(1, Math.max(0, wins / n));
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return Math.max(0, (centre - margin) / denom);
}

/** Mean, sample std-dev and t-statistic (mean / standard error) of per-trade net returns. */
export function summarizeTradeReturns(trades: { netRet: number }[]): { mean: number; std: number; tStat: number } {
  const n = trades.length;
  if (n === 0) return { mean: 0, std: 0, tStat: 0 };
  const mean = trades.reduce((acc, t) => acc + t.netRet, 0) / n;
  if (n < 2) return { mean, std: 0, tStat: 0 };
  const variance = trades.reduce((acc, t) => acc + (t.netRet - mean) ** 2, 0) / (n - 1);
  const std = Math.sqrt(variance);
  if (std <= 1e-8) return { mean, std, tStat: mean > 0 ? 10 : mean < 0 ? -10 : 0 };
  return { mean, std, tStat: mean / (std / Math.sqrt(n)) };
}

function toMs(t: number): number {
  return t < 1e11 ? t * 1000 : t;
}

function buildKaufmanErArray(candles: OHLCV[], endIdx: number): Float64Array {
  const erLen = 10;
  const diffs = new Float64Array(endIdx + 1);
  let pathSum = 0;
  const erArr = new Float64Array(endIdx + 1);
  erArr.fill(0.5);
  for (let k = 1; k <= endIdx; k++) {
    const d = Math.abs(candles[k].close - candles[k - 1].close);
    diffs[k] = d;
    pathSum += d;
    if (k > erLen) {
      pathSum -= diffs[k - erLen];
    }
    if (k >= erLen && pathSum > 0) {
      erArr[k] = Math.abs(candles[k].close - candles[k - erLen].close) / pathSum;
    }
  }
  return erArr;
}

interface PreparedBacktestArrays {
  len: number;
  timesMs: Float64Array;
  opens: Float64Array;
  highs: Float64Array;
  lows: Float64Array;
  closes: Float64Array;
  emaFast: Float64Array;
  emaMid: Float64Array;
  emaSlow: Float64Array;
  rsi: Float64Array;
  atr: Float64Array;
  adx: Float64Array;
  diPlus: Float64Array;
  diMinus: Float64Array;
  macd: Float64Array;
  macdSig: Float64Array;
  obv: Float64Array;
  obvEma: Float64Array;
  vwap: Float64Array;
  stState: Int8Array; // -1 = undefined, 0 = false, 1 = true
  erArr: Float64Array;
}

function prepareBacktestArrays(input: BacktestSeriesInput): PreparedBacktestArrays {
  const candles = input.candles;
  const n = candles.length;
  const timesMs = new Float64Array(n);
  const opens = new Float64Array(n);
  const highs = new Float64Array(n);
  const lows = new Float64Array(n);
  const closes = new Float64Array(n);
  const emaFast = new Float64Array(n);
  const emaMid = new Float64Array(n);
  const emaSlow = new Float64Array(n);
  const rsi = new Float64Array(n);
  const atr = new Float64Array(n);
  const adx = new Float64Array(n);
  const diPlus = new Float64Array(n);
  const diMinus = new Float64Array(n);
  const macd = new Float64Array(n);
  const macdSig = new Float64Array(n);
  const obv = new Float64Array(n);
  const obvEma = new Float64Array(n);
  const vwap = new Float64Array(n);
  const stState = new Int8Array(n);

  const {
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
    obv: obvIn,
    obvEma: obvEmaIn,
    vwapSeries,
    supertrendBullSeries,
  } = input;

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    timesMs[i] = toMs(c.time);
    opens[i] = c.open;
    highs[i] = c.high;
    lows[i] = c.low;
    closes[i] = c.close;

    const ef = emaFastSeries[i];
    emaFast[i] = ef !== undefined ? ef : NaN;
    const em = emaMidSeries[i];
    emaMid[i] = em !== undefined ? em : NaN;
    const es = emaSlowSeries[i];
    emaSlow[i] = es !== undefined ? es : NaN;
    const r = rsiSeries[i];
    rsi[i] = r !== undefined ? r : NaN;
    const a = atrSeries[i];
    atr[i] = a !== undefined ? a : NaN;
    const dx = adxSeries[i];
    adx[i] = dx !== undefined ? dx : NaN;
    const dp = diPlusSeries[i];
    diPlus[i] = dp !== undefined ? dp : NaN;
    const dm = diMinusSeries[i];
    diMinus[i] = dm !== undefined ? dm : NaN;
    const ml = macdLine[i];
    macd[i] = ml !== undefined ? ml : NaN;
    const sl = signalLine[i];
    macdSig[i] = sl !== undefined ? sl : NaN;
    obv[i] = obvIn[i];
    const oe = obvEmaIn[i];
    obvEma[i] = oe !== undefined ? oe : NaN;
    const vw = vwapSeries ? vwapSeries[i] : undefined;
    vwap[i] = vw !== undefined ? vw : NaN;
    const st = supertrendBullSeries ? supertrendBullSeries[i] : undefined;
    stState[i] = st === undefined ? -1 : st ? 1 : 0;
  }

  const erArr = buildKaufmanErArray(candles, n - 1);

  return {
    len: n,
    timesMs,
    opens,
    highs,
    lows,
    closes,
    emaFast,
    emaMid,
    emaSlow,
    rsi,
    atr,
    adx,
    diPlus,
    diMinus,
    macd,
    macdSig,
    obv,
    obvEma,
    vwap,
    stState,
    erArr,
  };
}

function simulateCausalWindow(
  prep: PreparedBacktestArrays,
  startIdx: number,
  endIdx: number,
  scoreThreshold: number,
  tradeStyle: TradeStyle,
  direction: 'long' | 'short',
  market: MarketType,
  cfg: SimConfig,
  precomputedRoundTripCostPct?: number
): {
  trades: CompletedTrade[];
  equity: number;
  maxDrawdown: number;
  sharpeRatio: number;
  totalSignals: number;
  limitSignalsCount: number;
  limitFilledCount: number;
  limitUnfilledCount: number;
} {
  const {
    timesMs,
    opens,
    highs,
    lows,
    closes,
    emaFast: emaFastArr,
    emaMid: emaMidArr,
    emaSlow: emaSlowArr,
    rsi: rsiArr,
    atr: atrArr,
    adx: adxArr,
    diPlus: diPlusArr,
    diMinus: diMinusArr,
    macd: macdArr,
    macdSig: macdSigArr,
    obv: obvArr,
    obvEma: obvEmaArr,
    vwap: vwapArr,
    stState: stArr,
    erArr,
  } = prep;

  const isSwing = tradeStyle === 'swing';
  const isLong = direction === 'long';
  const roundTripCostPct = precomputedRoundTripCostPct ?? getRoundTripTransactionCostPct(market) / 100;
  const sideFee = roundTripCostPct / 2;

  let equity = 1.0;
  let peakEquity = 1.0;
  let maxDrawdown = 0;

  let inPos = false;
  let entryPrice = 0;
  let entryBarIdx = -1;
  let stopLoss = 0;
  let takeProfit = 0;
  let initialRisk = 0;
  let peakFavorable = 0;
  let entryRegime = 'DEVELOPING TREND';
  let entrySignalType: SignalType = isLong ? 'BUY / BULLISH BIAS' : 'SELL / BEARISH BIAS';
  let entryProjMovePct = 0;
  let entryConfidencePct = 62;
  let entryOrderStyle: 'MARKET' | 'LIMIT' = 'MARKET';
  let entryVotes: CompletedTrade['indicatorVotes'] = {
    trendAligned: false,
    momentumAligned: false,
    volumeAligned: false,
    supertrendAligned: false,
  };

  // Pending Limit pullback order state (max 2-bar resting TTL)
  let pendingLimit: {
    limitPrice: number;
    sl: number;
    tp: number;
    expiresAtBar: number;
    regime: string;
    signalType: SignalType;
    projMovePct: number;
    confidencePct: number;
    votes: CompletedTrade['indicatorVotes'];
  } | null = null;

  let totalSignals = 0;
  let limitSignalsCount = 0;
  let limitFilledCount = 0;
  let limitUnfilledCount = 0;

  const trades: CompletedTrade[] = [];
  const reqScore = Math.max(1.5, scoreThreshold);

  const recordClosedTrade = (exitPrice: number) => {
    const grossRet = isLong
      ? (exitPrice - entryPrice) / entryPrice
      : (entryPrice - exitPrice) / entryPrice;
    const netRet = isLong
      ? (exitPrice * (1 - sideFee)) / (entryPrice * (1 + sideFee)) - 1
      : (entryPrice * (1 - sideFee) - exitPrice * (1 + sideFee)) / (entryPrice * (1 + sideFee));
    equity *= 1 + netRet;
    const realizedR =
      initialRisk > 0
        ? (isLong ? exitPrice - entryPrice : entryPrice - exitPrice) / initialRisk
        : 0;
    trades.push({
      netRet,
      grossRet,
      realizedR,
      regime: entryRegime,
      signalType: entrySignalType,
      projectedMovePct: entryProjMovePct,
      actualMovePct: Number((grossRet * 100).toFixed(2)),
      signalConfidencePct: entryConfidencePct,
      orderStyle: entryOrderStyle,
      indicatorVotes: entryVotes,
    });
    inPos = false;
  };

  for (let i = startIdx; i < endIdx; i++) {
    const barOpen = opens[i];
    const barHigh = highs[i];
    const barLow = lows[i];
    const barClose = closes[i];
    const nextOpen = opens[i + 1];
    const nextHigh = highs[i + 1];
    const nextLow = lows[i + 1];
    const nextClose = closes[i + 1];

    // Check resting pending Limit Order at next bar (i + 1) if waiting for pullback fill
    if (!inPos && pendingLimit !== null) {
      const lim = pendingLimit;
      const touch = simulateLimitOrderTouch(
        { open: nextOpen, high: nextHigh, low: nextLow },
        direction,
        lim.limitPrice
      );
      if (touch.filled && touch.fillPrice !== null && touch.fillPrice > 0) {
        limitFilledCount++;
        entryPrice = touch.fillPrice;
        entryBarIdx = i + 1;
        stopLoss = lim.sl;
        takeProfit = lim.tp;
        initialRisk = Math.max(
          isLong ? entryPrice - stopLoss : stopLoss - entryPrice,
          entryPrice * 0.005
        );
        peakFavorable = entryPrice;
        entryRegime = lim.regime;
        entrySignalType = lim.signalType;
        entryProjMovePct = Number(((Math.abs(takeProfit - entryPrice) / entryPrice) * 100 * 0.72).toFixed(2));
        entryConfidencePct = lim.confidencePct;
        entryOrderStyle = 'LIMIT';
        entryVotes = lim.votes;
        pendingLimit = null;
        inPos = true;

        let exitPrice: number | null = null;
        if (isLong) {
          if (nextLow <= stopLoss) exitPrice = Math.min(entryPrice, stopLoss);
          else if (nextHigh >= takeProfit) exitPrice = takeProfit;
          else peakFavorable = Math.max(peakFavorable, nextHigh);
        } else {
          if (nextHigh >= stopLoss) exitPrice = Math.max(entryPrice, stopLoss);
          else if (nextLow <= takeProfit) exitPrice = takeProfit;
          else peakFavorable = Math.min(peakFavorable, nextLow);
        }
        if (exitPrice !== null) {
          recordClosedTrade(exitPrice);
        }
      } else if (i + 1 >= lim.expiresAtBar) {
        limitUnfilledCount++;
        pendingLimit = null;
      }

      if (equity > peakEquity) peakEquity = equity;
      const dd = ((equity - peakEquity) / peakEquity) * 100;
      if (dd < maxDrawdown) maxDrawdown = dd;
      continue;
    }

    // Evaluate entry signal strictly at bar `i` close -> fill at `nextBar.open` (bar `i + 1`) or Limit pullback
    if (!inPos) {
      const efVal = emaFastArr[i];
      const emaFast = efVal === efVal ? efVal : barClose;
      const emVal = emaMidArr[i];
      const emaMid = emVal === emVal ? emVal : emaFast;
      const esVal = emaSlowArr[i];
      const emaSlow = esVal === esVal ? esVal : emaMid;
      const rVal = rsiArr[i];
      const rsi = rVal === rVal ? rVal : 50;
      const dxVal = adxArr[i];
      const adx = dxVal === dxVal ? dxVal : 20;
      const dpVal = diPlusArr[i];
      const diPlus = dpVal === dpVal ? dpVal : 20;
      const dmVal = diMinusArr[i];
      const diMinus = dmVal === dmVal ? dmVal : 20;
      const macd = macdArr[i];
      const macdSig = macdSigArr[i];
      const obvVal = obvArr[i];
      const obvEmaVal = obvEmaArr[i];
      const hasVol = obvVal !== 0 && obvEmaVal === obvEmaVal;
      const vwapVal = vwapArr[i];
      const aVal = atrArr[i];
      const atr = aVal === aVal ? aVal : Math.max(barHigh - barLow, barClose * 0.015);
      const safeAtr = atr > 0 ? atr : Math.max(barClose * 0.015, 1e-6);
      const er = erArr[i];
      const extAtr = (barClose - emaFast) / safeAtr;
      const dist200Atr = (barClose - emaSlow) / safeAtr;
      const prevRsiRaw = i > 0 ? rsiArr[i - 1] : rVal;
      const prevRsi = prevRsiRaw === prevRsiRaw ? prevRsiRaw : rsi;

      let barScore = 0;
      if (emaFast > emaMid && barClose > emaFast) barScore += 1.0;
      else if (emaFast < emaMid && barClose < emaFast) barScore -= 1.0;
      if (emaMid > emaSlow) barScore += 0.5;
      else if (emaMid < emaSlow) barScore -= 0.5;

      if (adx >= cfg.minAdx) {
        if (diPlus > diMinus) barScore += 1.0;
        else if (diMinus > diPlus) barScore -= 1.0;
      }

      const macdBull = macd === macd && macdSig === macdSig && macd > macdSig;
      const macdBear = macd === macd && macdSig === macdSig && macd < macdSig;
      if (macdBull) barScore += 1.0;
      else if (macdBear) barScore -= 1.0;

      if (hasVol) {
        if (obvVal > obvEmaVal) barScore += 0.5;
        else if (obvVal < obvEmaVal) barScore -= 0.5;
      }

      const st = stArr[i];
      if (st !== -1) {
        barScore += st === 1 ? 0.5 : -0.5;
      }
      if (!isSwing && vwapVal === vwapVal && vwapVal > 0) {
        barScore += barClose >= vwapVal ? 0.5 : -0.5;
      }

      const barRange = barHigh - barLow;
      const bullCandleOk =
        barClose >= barOpen * 0.996 ||
        (barRange > 0 && (barClose - barLow) / barRange >= 0.42);
      const bearCandleOk =
        barClose <= barOpen * 1.004 ||
        (barRange > 0 && (barHigh - barClose) / barRange >= 0.42);

      const qualifies = isLong
        ? barScore >= reqScore &&
          adx >= cfg.minAdx &&
          diPlus > diMinus &&
          (barClose > emaMid || (barScore >= 2.5 && barClose > emaFast)) &&
          (barClose > emaSlow || (barScore >= 2.5 && dist200Atr >= -1.2)) &&
          (dist200Atr <= 3.8 || (extAtr <= 2.1 && rsi <= 74)) &&
          er >= cfg.minEr &&
          extAtr <= 2.55 &&
          bullCandleOk &&
          rsi >= cfg.rsiLow &&
          rsi <= cfg.rsiHigh
        : barScore <= -reqScore &&
          adx >= cfg.minAdx &&
          diMinus > diPlus &&
          (barClose < emaMid || (barScore <= -2.5 && barClose < emaFast)) &&
          (barClose < emaSlow || (barScore <= -2.5 && dist200Atr <= 1.2)) &&
          (dist200Atr >= -3.5 || (extAtr >= -2.1 && rsi >= 26)) &&
          !(rsi > 60 && rsi > prevRsi) &&
          er >= cfg.minEr &&
          extAtr >= -2.55 &&
          bearCandleOk &&
          rsi >= 100 - cfg.rsiHigh &&
          rsi <= 100 - cfg.rsiLow;

      if (qualifies) {
        totalSignals++;
        const absB = Math.abs(barScore);
        const signalType: SignalType = isLong
          ? absB >= 3.5 && dist200Atr <= 2.9
            ? 'STRONG BUY'
            : 'BUY / BULLISH BIAS'
          : absB >= 3.5 && dist200Atr >= -2.6
          ? 'STRONG SELL'
          : 'SELL / BEARISH BIAS';
        const regimeLabel = adx >= 25 ? 'STRONG TREND' : 'DEVELOPING TREND';
        const sigConf = Math.round(
          Math.min(93, Math.max(52, 50 + absB * 6.5 + Math.max(0, adx - 18) * 0.4 + er * 16 - Math.max(0, Math.abs(dist200Atr) - 2.4) * 5))
        );
        const votes: CompletedTrade['indicatorVotes'] = {
          trendAligned: isLong ? emaFast > emaMid && emaMid >= emaSlow * 0.99 : emaFast < emaMid && emaMid <= emaSlow * 1.01,
          momentumAligned: isLong ? macdBull : macdBear,
          volumeAligned: hasVol ? (isLong ? obvVal > obvEmaVal : obvVal < obvEmaVal) : false,
          supertrendAligned: st !== -1 ? (isLong ? st === 1 : st === 0) : false,
        };

        // Stretched pullbacks (> 1.45 ATR from EMA21) rest a Limit order for a retracement rather than market-chasing
        const needsLimitPullback = isLong ? extAtr > 1.45 : extAtr < -1.45;

        if (needsLimitPullback) {
          limitSignalsCount++;
          const limPrice = isLong
            ? Math.max(emaFast, barClose - 0.38 * safeAtr)
            : Math.min(emaFast, barClose + 0.38 * safeAtr);
          const limSl = isLong
            ? Math.max(1e-6, limPrice - cfg.slAtrMult * safeAtr)
            : limPrice + cfg.slAtrMult * safeAtr;
          const limTp = isLong
            ? limPrice + cfg.tpAtrMult * safeAtr
            : Math.max(1e-6, limPrice - cfg.tpAtrMult * safeAtr);

          // Check immediate fill on nextOpen/nextLow/nextHigh
          const touch = simulateLimitOrderTouch(
            { open: nextOpen, high: nextHigh, low: nextLow },
            direction,
            limPrice
          );
          if (touch.filled && touch.fillPrice !== null && touch.fillPrice > 0) {
            limitFilledCount++;
            entryPrice = touch.fillPrice;
            entryBarIdx = i + 1;
            stopLoss = limSl;
            takeProfit = limTp;
            initialRisk = Math.max(
              isLong ? entryPrice - stopLoss : stopLoss - entryPrice,
              entryPrice * 0.005
            );
            peakFavorable = entryPrice;
            entryRegime = regimeLabel;
            entrySignalType = signalType;
            entryProjMovePct = Number(((Math.abs(takeProfit - entryPrice) / entryPrice) * 100 * 0.72).toFixed(2));
            entryConfidencePct = sigConf;
            entryOrderStyle = 'LIMIT';
            entryVotes = votes;
            inPos = true;

            let exitPrice: number | null = null;
            if (isLong) {
              if (nextLow <= stopLoss) exitPrice = Math.min(entryPrice, stopLoss);
              else if (nextHigh >= takeProfit) exitPrice = takeProfit;
              else peakFavorable = Math.max(peakFavorable, nextHigh);
            } else {
              if (nextHigh >= stopLoss) exitPrice = Math.max(entryPrice, stopLoss);
              else if (nextLow <= takeProfit) exitPrice = takeProfit;
              else peakFavorable = Math.min(peakFavorable, nextLow);
            }
            if (exitPrice !== null) {
              recordClosedTrade(exitPrice);
            }
          } else {
            pendingLimit = {
              limitPrice: limPrice,
              sl: limSl,
              tp: limTp,
              expiresAtBar: i + 3,
              regime: regimeLabel,
              signalType,
              projMovePct: Number(((cfg.tpAtrMult * safeAtr) / Math.max(limPrice, 1e-6) * 100 * 0.72).toFixed(2)),
              confidencePct: sigConf,
              votes,
            };
          }
        } else {
          entryPrice = nextOpen > 0 ? nextOpen : nextClose;
          entryBarIdx = i + 1;
          peakFavorable = entryPrice;
          entryRegime = regimeLabel;
          entrySignalType = signalType;
          entryConfidencePct = sigConf;
          entryOrderStyle = 'MARKET';
          entryVotes = votes;

          if (isLong) {
            stopLoss = Math.max(1e-6, entryPrice - cfg.slAtrMult * safeAtr);
            takeProfit = entryPrice + cfg.tpAtrMult * safeAtr;
            initialRisk = Math.max(entryPrice - stopLoss, entryPrice * 0.005);
          } else {
            stopLoss = entryPrice + cfg.slAtrMult * safeAtr;
            takeProfit = Math.max(1e-6, entryPrice - cfg.tpAtrMult * safeAtr);
            initialRisk = Math.max(stopLoss - entryPrice, entryPrice * 0.005);
          }
          entryProjMovePct = Number(((Math.abs(takeProfit - entryPrice) / Math.max(entryPrice, 1e-6)) * 100 * 0.72).toFixed(2));
          inPos = true;

          // Check entry bar (nextBar = i + 1) immediately for intrabar SL/TP hit (NO entry-bar immunity!)
          let exitPrice: number | null = null;
          if (isLong) {
            if (nextLow <= stopLoss) exitPrice = Math.min(nextOpen, stopLoss);
            else if (nextHigh >= takeProfit) exitPrice = Math.max(nextOpen, takeProfit);
            else peakFavorable = Math.max(peakFavorable, nextHigh);
          } else {
            if (nextHigh >= stopLoss) exitPrice = Math.max(nextOpen, stopLoss);
            else if (nextLow <= takeProfit) exitPrice = Math.min(nextOpen, takeProfit);
            else peakFavorable = Math.min(peakFavorable, nextLow);
          }

          if (exitPrice !== null && entryPrice > 0) {
            recordClosedTrade(exitPrice);
          }
        }
      }
    } else {
      // Position held from earlier bar; tighten causal stops using closed bar `i`, then check `nextBar` (SL before TP)
      const emVal = emaMidArr[i];
      const emaMid = emVal === emVal ? emVal : barClose;
      const rVal = rsiArr[i];
      const rsi = rVal === rVal ? rVal : 50;
      const aVal = atrArr[i];
      const curAtr = aVal === aVal ? aVal : Math.max(barHigh - barLow, barClose * 0.015);
      const heldBars = i + 1 - entryBarIdx;

      if (isLong) {
        peakFavorable = Math.max(peakFavorable, barHigh);
        const mfe = peakFavorable - entryPrice;
        if (mfe >= 1.45 * initialRisk) {
          stopLoss = Math.max(stopLoss, entryPrice * (1 + roundTripCostPct * 1.15));
        }
        if (mfe >= 2.0 * initialRisk) {
          const profitFloor = entryPrice * (1 + roundTripCostPct) + 0.75 * initialRisk;
          const chandelier = Math.max(profitFloor, peakFavorable - 1.8 * curAtr);
          stopLoss = Math.max(stopLoss, chandelier);
        }
      } else {
        peakFavorable = Math.min(peakFavorable, barLow);
        const mfe = entryPrice - peakFavorable;
        if (mfe >= 1.45 * initialRisk) {
          stopLoss = Math.min(stopLoss, Math.max(1e-6, entryPrice * (1 - roundTripCostPct * 1.15)));
        }
        if (mfe >= 2.0 * initialRisk) {
          const profitFloor = Math.max(1e-6, entryPrice * (1 - roundTripCostPct) - 0.75 * initialRisk);
          const chandelier = Math.min(profitFloor, peakFavorable + 1.8 * curAtr);
          stopLoss = Math.min(stopLoss, Math.max(1e-6, chandelier));
        }
      }

      let exitPrice: number | null = null;
      if (isLong) {
        if (nextLow <= stopLoss) {
          exitPrice = Math.min(nextOpen, stopLoss);
        } else if (nextHigh >= takeProfit) {
          exitPrice = Math.max(nextOpen, takeProfit);
        } else if (heldBars >= 3 && barClose < emaMid && rsi < 38) {
          exitPrice = nextClose;
        } else if (heldBars >= cfg.maxHoldBars) {
          exitPrice = nextClose;
        } else {
          peakFavorable = Math.max(peakFavorable, nextHigh);
        }
      } else {
        if (nextHigh >= stopLoss) {
          exitPrice = Math.max(nextOpen, stopLoss);
        } else if (nextLow <= takeProfit) {
          exitPrice = Math.min(nextOpen, takeProfit);
        } else if (heldBars >= 3 && barClose > emaMid && rsi > 62) {
          exitPrice = nextClose;
        } else if (heldBars >= cfg.maxHoldBars) {
          exitPrice = nextClose;
        } else {
          peakFavorable = Math.min(peakFavorable, nextLow);
        }
      }

      if (exitPrice !== null && entryPrice > 0) {
        recordClosedTrade(exitPrice);
      }
    }

    if (equity > peakEquity) peakEquity = equity;
    const dd = ((equity - peakEquity) / peakEquity) * 100;
    if (dd < maxDrawdown) maxDrawdown = dd;
  }

  if (pendingLimit !== null) {
    limitUnfilledCount++;
    pendingLimit = null;
  }

  // Mark-to-market open trade cleanly at final bar `endIdx` close
  if (inPos && entryPrice > 0) {
    const finalClose = closes[endIdx];
    recordClosedTrade(finalClose);
  }

  let sharpeRatio = 0;
  if (trades.length >= 2) {
    const { mean, std } = summarizeTradeReturns(trades);
    if (std > 1e-8) {
      const spanMs = timesMs[endIdx] - timesMs[startIdx];
      const years = spanMs > 0 ? spanMs / (365.25 * 24 * 3600 * 1000) : 0;
      const tradesPerYear = years > 0 ? trades.length / years : trades.length;
      const annualFactor = Math.sqrt(Math.max(1, Math.min(252, tradesPerYear)));
      sharpeRatio = Number(((mean / std) * annualFactor).toFixed(2));
    }
  }

  return {
    trades,
    equity,
    maxDrawdown,
    sharpeRatio,
    totalSignals,
    limitSignalsCount,
    limitFilledCount,
    limitUnfilledCount,
  };
}

/**
 * Runs realistic causal strategy backtest with proper intrabar entry-bar risk checks,
 * pullback Limit Order fill verification, directional vs executable vs net-after-cost accuracy,
 * prediction MAE tracking, indicator attribution, and untouched holdout validation.
 */
export function runInstitutionalBacktest(
  input: BacktestSeriesInput,
  scoreThreshold: number = 2,
  tradeStyle: TradeStyle = 'swing',
  direction: 'long' | 'short' = 'long',
  market: MarketType = 'stocks'
): BacktestResult {
  const n = input.candles.length;
  const transactionCostBps = Math.round(getRoundTripTransactionCostPct(market) * 100);
  if (n < 40) {
    return {
      strategyReturn: 0,
      buyHoldReturn: 0,
      tradesCount: 0,
      winningTrades: 0,
      losingTrades: 0,
      totalSignals: 0,
      limitSignalsCount: 0,
      limitFilledCount: 0,
      limitUnfilledCount: 0,
      directionalAccuracy: 0,
      executableAccuracy: 0,
      netAfterCostAccuracy: 0,
      avgProjectedMovePct: 0,
      avgActualMovePct: 0,
      avgPredictionErrorPct: 0,
      falseSignalRate: 0,
      confidenceBuckets: [],
      bySignalType: [],
      byIndicator: [],
      scoreThreshold,
      winRate: 0,
      profitFactor: 0,
      maxDrawdown: 0,
      avgRR: 0,
      avgWinPct: 0,
      avgLossPct: 0,
      expectancyPct: 0,
      expectancyTStat: 0,
      winRateLowerBound: 0,
      sharpeRatio: 0,
      transactionCostBps,
      byRegime: [],
    };
  }

  const startIdx = Math.min(Math.max(30, Math.floor(n * 0.2)), n - 15);
  const endIdx = n - 1;
  const isSwing = tradeStyle === 'swing';
  const roundTripCostPct = getRoundTripTransactionCostPct(market) / 100;
  const prep = prepareBacktestArrays(input);

  // Baseline realistic structural ATR exits tuned for representative trade sample + >1.6 R:R
  const baselineCfg: SimConfig = {
    minAdx: 13,
    slAtrMult: isSwing ? 1.85 : 1.45,
    tpAtrMult: isSwing ? 3.1 : 2.45,
    rsiLow: 36,
    rsiHigh: 74,
    maxHoldBars: isSwing ? 28 : 20,
    minEr: 0.14,
  };

  // Causal Dynamic Parameter Optimization on Train [startIdx..splitIdx] -> Validation [splitIdx..optEndIdx]
  // Final holdout slice [optEndIdx..endIdx] remains UNTOUCHED by parameter optimization
  const holdoutSplitIdx =
    endIdx - startIdx >= 40 ? startIdx + Math.floor((endIdx - startIdx) * 0.75) : endIdx;
  const splitIdx = startIdx + Math.floor((holdoutSplitIdx - startIdx) * 0.65);
  let activeCfg = baselineCfg;
  let paramOptInfo: BacktestResult['parameterOptimization'];

  if (holdoutSplitIdx - splitIdx >= 12 && splitIdx - startIdx >= 18) {
    const candidates: SimConfig[] = [
      baselineCfg,
      { ...baselineCfg, minAdx: 17, slAtrMult: isSwing ? 1.8 : 1.4, tpAtrMult: isSwing ? 2.9 : 2.35, minEr: 0.2 },
      { ...baselineCfg, minAdx: 20, rsiLow: 42, rsiHigh: 70, minEr: 0.24 },
    ];

    let bestInSampleCfg = baselineCfg;
    let bestInSampleScore = -Infinity;
    for (const c of candidates) {
      const res = simulateCausalWindow(
        prep,
        startIdx,
        splitIdx,
        scoreThreshold,
        tradeStyle,
        direction,
        market,
        c,
        roundTripCostPct
      );
      const score =
        res.trades.length >= MIN_OPT_TRADES_IN_SAMPLE ? summarizeTradeReturns(res.trades).tStat : -99;
      if (score > bestInSampleScore) {
        bestInSampleScore = score;
        bestInSampleCfg = c;
      }
    }

    const baseOos = simulateCausalWindow(
      prep,
      splitIdx,
      holdoutSplitIdx,
      scoreThreshold,
      tradeStyle,
      direction,
      market,
      baselineCfg,
      roundTripCostPct
    );
    const candOos = simulateCausalWindow(
      prep,
      splitIdx,
      holdoutSplitIdx,
      scoreThreshold,
      tradeStyle,
      direction,
      market,
      bestInSampleCfg,
      roundTripCostPct
    );
    const baseOosMean = summarizeTradeReturns(baseOos.trades).mean;
    const candOosMean = summarizeTradeReturns(candOos.trades).mean;

    const candBetter =
      bestInSampleCfg !== baselineCfg &&
      candOos.trades.length >= MIN_OOS_TRADES_TO_ADOPT &&
      candOosMean > 0 &&
      candOosMean >= baseOosMean &&
      candOos.sharpeRatio >= baseOos.sharpeRatio &&
      candOos.equity >= baseOos.equity;

    activeCfg = candBetter ? bestInSampleCfg : baselineCfg;
    paramOptInfo = {
      applied: candBetter,
      baselineOosSharpe: baseOos.sharpeRatio,
      candidateOosSharpe: candOos.sharpeRatio,
      rolledBack: bestInSampleCfg !== baselineCfg && !candBetter,
      selectedMinScore: scoreThreshold,
    };
  }

  const finalSim = simulateCausalWindow(
    prep,
    startIdx,
    endIdx,
    scoreThreshold,
    tradeStyle,
    direction,
    market,
    activeCfg,
    roundTripCostPct
  );
  const trades = finalSim.trades;
  const tradesCount = trades.length;

  let winningTrades = 0;
  let losingTrades = 0;
  let grossWinningTrades = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let totalR = 0;
  let sumRetPct = 0;
  let sumProjMovePct = 0;
  let sumActualMovePct = 0;
  let sumAbsMoveErrorPct = 0;

  const regimeBuckets = new Map<string, { trades: number; wins: number; sumPct: number }>();
  const sigTypeBuckets = new Map<
    SignalType,
    { signals: number; wins: number; sumProj: number; sumAct: number; sumErr: number; sumNetPct: number }
  >();
  const indStats: Record<string, { label: string; samples: number; wins: number; sumNetPct: number }> = {
    trend: { label: 'EMA Trend Stack', samples: 0, wins: 0, sumNetPct: 0 },
    momentum: { label: 'MACD Momentum', samples: 0, wins: 0, sumNetPct: 0 },
    volume: { label: 'OBV Volume Flow', samples: 0, wins: 0, sumNetPct: 0 },
    supertrend: { label: 'Supertrend', samples: 0, wins: 0, sumNetPct: 0 },
  };
  const tradeConfObservations: CalibrationObservation[] = [];

  for (const t of trades) {
    totalR += t.realizedR;
    const pct = t.netRet * 100;
    sumRetPct += pct;
    sumProjMovePct += t.projectedMovePct;
    sumActualMovePct += t.actualMovePct;
    const moveErr = Math.abs(Math.abs(t.actualMovePct) - t.projectedMovePct);
    sumAbsMoveErrorPct += moveErr;

    if (t.grossRet > 0) grossWinningTrades++;
    if (t.netRet > 0) {
      winningTrades++;
      grossProfit += t.netRet;
    } else {
      losingTrades++;
      grossLoss += Math.abs(t.netRet);
    }

    tradeConfObservations.push({
      predictedProbPct: t.signalConfidencePct,
      actualWin: t.netRet > 0,
    });

    const rb = regimeBuckets.get(t.regime) || { trades: 0, wins: 0, sumPct: 0 };
    rb.trades++;
    if (t.netRet > 0) rb.wins++;
    rb.sumPct += pct;
    regimeBuckets.set(t.regime, rb);

    const sb = sigTypeBuckets.get(t.signalType) || {
      signals: 0,
      wins: 0,
      sumProj: 0,
      sumAct: 0,
      sumErr: 0,
      sumNetPct: 0,
    };
    sb.signals++;
    if (t.netRet > 0) sb.wins++;
    sb.sumProj += t.projectedMovePct;
    sb.sumAct += t.actualMovePct;
    sb.sumErr += moveErr;
    sb.sumNetPct += pct;
    sigTypeBuckets.set(t.signalType, sb);

    if (t.indicatorVotes.trendAligned) {
      indStats.trend.samples++;
      if (t.netRet > 0) indStats.trend.wins++;
      indStats.trend.sumNetPct += pct;
    }
    if (t.indicatorVotes.momentumAligned) {
      indStats.momentum.samples++;
      if (t.netRet > 0) indStats.momentum.wins++;
      indStats.momentum.sumNetPct += pct;
    }
    if (t.indicatorVotes.volumeAligned) {
      indStats.volume.samples++;
      if (t.netRet > 0) indStats.volume.wins++;
      indStats.volume.sumNetPct += pct;
    }
    if (t.indicatorVotes.supertrendAligned) {
      indStats.supertrend.samples++;
      if (t.netRet > 0) indStats.supertrend.wins++;
      indStats.supertrend.sumNetPct += pct;
    }
  }

  const startPrice = input.candles[startIdx].close;
  const endPrice = input.candles[endIdx].close;
  const buyHoldReturn = startPrice > 0 ? ((endPrice - startPrice) / startPrice) * 100 : 0;
  const strategyReturn = (finalSim.equity - 1) * 100;
  const winRate = tradesCount > 0 ? (winningTrades / tradesCount) * 100 : 0;
  const executableAccuracy = tradesCount > 0 ? (grossWinningTrades / tradesCount) * 100 : 0;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 3.5 : 0;
  const avgRR = tradesCount > 0 ? totalR / tradesCount : 0;
  const avgWinPct = winningTrades > 0 ? (grossProfit / winningTrades) * 100 : 0;
  const avgLossPct = losingTrades > 0 ? -(grossLoss / losingTrades) * 100 : 0;
  const expectancyPct = tradesCount > 0 ? sumRetPct / tradesCount : 0;
  const expectancyTStat = summarizeTradeReturns(trades).tStat;
  const winRateLowerBound = wilsonLowerBound(winningTrades, tradesCount) * 100;

  const byRegime: RegimePerformanceBreakdown[] = Array.from(regimeBuckets.entries()).map(([regime, stats]) => ({
    regime,
    trades: stats.trades,
    winRate: Number(((stats.wins / stats.trades) * 100).toFixed(1)),
    expectancyPct: Number((stats.sumPct / stats.trades).toFixed(2)),
  }));

  const bySignalType: SignalTypePerformanceBreakdown[] = Array.from(sigTypeBuckets.entries()).map(([signal, s]) => ({
    signal,
    signals: s.signals,
    executableTrades: s.signals,
    winRate: Number(((s.wins / s.signals) * 100).toFixed(1)),
    avgProjectedMovePct: Number((s.sumProj / s.signals).toFixed(2)),
    avgActualMovePct: Number((s.sumAct / s.signals).toFixed(2)),
    avgErrorPct: Number((s.sumErr / s.signals).toFixed(2)),
    avgNetReturnPct: Number((s.sumNetPct / s.signals).toFixed(2)),
  }));

  const byIndicator: IndicatorAttributionBreakdown[] = Object.values(indStats)
    .filter((s) => s.samples > 0)
    .map((s) => ({
      category: s.label,
      samples: s.samples,
      directionalWinRate: Number(((s.wins / s.samples) * 100).toFixed(1)),
      avgContribution: Number((s.sumNetPct / s.samples).toFixed(2)),
    }));

  const confidenceBuckets: ConfidenceCalibrationBucket[] = buildConfidenceCalibrationReport(
    65,
    tradeConfObservations,
    endIdx
  ).buckets;

  // Untouched holdout validation on final ~25% slice when long enough
  let holdoutValidation: BacktestResult['holdoutValidation'];
  if (holdoutSplitIdx < endIdx && endIdx - holdoutSplitIdx >= 10) {
    const holdSim = simulateCausalWindow(
      prep,
      holdoutSplitIdx,
      endIdx,
      scoreThreshold,
      tradeStyle,
      direction,
      market,
      activeCfg,
      roundTripCostPct
    );
    const hTrades = holdSim.trades;
    const hCount = hTrades.length;
    const hNetWins = hTrades.filter((t) => t.netRet > 0).length;
    const hGrossWins = hTrades.filter((t) => t.grossRet > 0).length;
    const hMae =
      hCount > 0
        ? hTrades.reduce((acc, t) => acc + Math.abs(Math.abs(t.actualMovePct) - t.projectedMovePct), 0) / hCount
        : 0;
    const hExp = hCount > 0 ? hTrades.reduce((acc, t) => acc + t.netRet * 100, 0) / hCount : 0;

    holdoutValidation = {
      signals: holdSim.totalSignals,
      executableTrades: hCount,
      winRate: hCount > 0 ? Number(((hNetWins / hCount) * 100).toFixed(1)) : 0,
      directionalAccuracy: hCount > 0 ? Number(((hGrossWins / hCount) * 100).toFixed(1)) : 0,
      netAfterCostAccuracy: hCount > 0 ? Number(((hNetWins / hCount) * 100).toFixed(1)) : 0,
      maePct: Number(hMae.toFixed(2)),
      expectancyPct: Number(hExp.toFixed(2)),
      note:
        hCount >= 3
          ? 'Untouched chronological final 25% slice verified after optimization freeze.'
          : 'Insufficient closed trades in final chronological 25% slice.',
    };
  }

  return {
    strategyReturn: Number(strategyReturn.toFixed(2)),
    buyHoldReturn: Number(buyHoldReturn.toFixed(2)),
    tradesCount,
    winningTrades,
    losingTrades,
    totalSignals: finalSim.totalSignals,
    limitSignalsCount: finalSim.limitSignalsCount,
    limitFilledCount: finalSim.limitFilledCount,
    limitUnfilledCount: finalSim.limitUnfilledCount,
    directionalAccuracy: Number(executableAccuracy.toFixed(1)),
    executableAccuracy: Number(executableAccuracy.toFixed(1)),
    netAfterCostAccuracy: Number(winRate.toFixed(1)),
    avgProjectedMovePct: tradesCount > 0 ? Number((sumProjMovePct / tradesCount).toFixed(2)) : 0,
    avgActualMovePct: tradesCount > 0 ? Number((sumActualMovePct / tradesCount).toFixed(2)) : 0,
    avgPredictionErrorPct: tradesCount > 0 ? Number((sumAbsMoveErrorPct / tradesCount).toFixed(2)) : 0,
    falseSignalRate: tradesCount > 0 ? Number(((losingTrades / tradesCount) * 100).toFixed(1)) : 0,
    confidenceBuckets,
    bySignalType,
    byIndicator,
    holdoutValidation,
    scoreThreshold,
    winRate: Number(winRate.toFixed(1)),
    profitFactor: Number(Math.min(9.99, profitFactor).toFixed(2)),
    maxDrawdown: Number(finalSim.maxDrawdown.toFixed(2)),
    avgRR: Number(avgRR.toFixed(2)),
    avgWinPct: Number(avgWinPct.toFixed(2)),
    avgLossPct: Number(avgLossPct.toFixed(2)),
    expectancyPct: Number(expectancyPct.toFixed(2)),
    expectancyTStat: Number(expectancyTStat.toFixed(2)),
    winRateLowerBound: Number(winRateLowerBound.toFixed(1)),
    sharpeRatio: finalSim.sharpeRatio,
    transactionCostBps,
    byRegime,
    parameterOptimization: paramOptInfo,
  };
}
