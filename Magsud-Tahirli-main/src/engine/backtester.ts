import {
  BacktestResult,
  MarketType,
  OHLCV,
  RegimePerformanceBreakdown,
  TradeStyle,
} from '../types/market';
import { getRoundTripTransactionCostPct } from './falseSignalFilter';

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
  realizedR: number;
  regime: string;
  /** Max adverse excursion: worst % the price moved against the position while it was open (>= 0). */
  maePct: number;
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
  // Drawdown tracking: equity only changes when a trade closes, so we also track the
  // worst open-trade (mark-to-market) equity, otherwise drawdown is understated.
  let entryEquity = 1.0;
  let tradeWorstEquity = Infinity;
  let tradeMaePct = 0;
  const markAdverse = (extremePrice: number): void => {
    if (!(entryPrice > 0) || !(extremePrice > 0)) return;
    const unrealized = isLong
      ? (extremePrice * (1 - sideFee)) / (entryPrice * (1 + sideFee)) - 1
      : (entryPrice * (1 - sideFee) - extremePrice * (1 + sideFee)) / (entryPrice * (1 + sideFee));
    tradeWorstEquity = Math.min(tradeWorstEquity, entryEquity * (1 + unrealized));
    const adverse = isLong ? (entryPrice - extremePrice) / entryPrice : (extremePrice - entryPrice) / entryPrice;
    tradeMaePct = Math.max(tradeMaePct, adverse * 100);
  };
  let entryRegime = 'DEVELOPING TREND';

  const trades: CompletedTrade[] = [];
  const reqScore = Math.max(1.5, scoreThreshold);

  for (let i = startIdx; i < endIdx; i++) {
    const barOpen = opens[i];
    const barHigh = highs[i];
    const barLow = lows[i];
    const barClose = closes[i];
    const nextOpen = opens[i + 1];
    const nextHigh = highs[i + 1];
    const nextLow = lows[i + 1];
    const nextClose = closes[i + 1];

    // Evaluate entry signal strictly at bar `i` close -> fill at `nextBar.open` (bar `i + 1`)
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

      let barScore = 0;
      if (emaFast > emaMid && barClose > emaFast) barScore += 1.0;
      else if (emaFast < emaMid && barClose < emaFast) barScore -= 1.0;
      if (emaMid > emaSlow) barScore += 0.5;
      else if (emaMid < emaSlow) barScore -= 0.5;

      if (adx >= cfg.minAdx) {
        if (diPlus > diMinus) barScore += 1.0;
        else if (diMinus > diPlus) barScore -= 1.0;
      }

      if (macd === macd && macdSig === macdSig) {
        if (macd > macdSig) barScore += 1.0;
        else if (macd < macdSig) barScore -= 1.0;
      }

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
        (barRange > 0 && (barClose - barLow) / barRange >= 0.38);
      const bearCandleOk =
        barClose <= barOpen * 1.004 ||
        (barRange > 0 && (barHigh - barClose) / barRange >= 0.38);

      const qualifies = isLong
        ? barScore >= reqScore &&
          adx >= cfg.minAdx &&
          diPlus > diMinus &&
          barClose > emaMid &&
          (barClose > emaSlow || barScore >= 3.5) &&
          er >= cfg.minEr &&
          extAtr <= 2.35 &&
          bullCandleOk &&
          rsi >= cfg.rsiLow &&
          rsi <= cfg.rsiHigh
        : barScore <= -reqScore &&
          adx >= cfg.minAdx &&
          diMinus > diPlus &&
          barClose < emaMid &&
          (barClose < emaSlow || barScore <= -3.5) &&
          er >= cfg.minEr &&
          extAtr >= -2.35 &&
          bearCandleOk &&
          rsi >= 100 - cfg.rsiHigh &&
          rsi <= 100 - cfg.rsiLow;

      if (qualifies) {
        entryPrice = nextOpen > 0 ? nextOpen : nextClose;
        entryBarIdx = i + 1;
        peakFavorable = entryPrice;
        entryRegime = adx >= 25 ? 'STRONG TREND' : 'DEVELOPING TREND';

        if (isLong) {
          stopLoss = Math.max(1e-6, entryPrice - cfg.slAtrMult * safeAtr);
          takeProfit = entryPrice + cfg.tpAtrMult * safeAtr;
          initialRisk = Math.max(entryPrice - stopLoss, entryPrice * 0.005);
        } else {
          stopLoss = entryPrice + cfg.slAtrMult * safeAtr;
          takeProfit = Math.max(1e-6, entryPrice - cfg.tpAtrMult * safeAtr);
          initialRisk = Math.max(stopLoss - entryPrice, entryPrice * 0.005);
        }
        inPos = true;
        entryEquity = equity;
        tradeWorstEquity = Infinity;
        tradeMaePct = 0;
        markAdverse(isLong ? nextLow : nextHigh);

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
          const netRet = isLong
            ? (exitPrice * (1 - sideFee)) / (entryPrice * (1 + sideFee)) - 1
            : (entryPrice * (1 - sideFee) - exitPrice * (1 + sideFee)) / (entryPrice * (1 + sideFee));
          equity *= 1 + netRet;
          const realizedR =
            initialRisk > 0
              ? (isLong ? exitPrice - entryPrice : entryPrice - exitPrice) / initialRisk
              : 0;
          trades.push({ netRet, realizedR, regime: entryRegime, maePct: tradeMaePct });
          inPos = false;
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
        if (mfe >= 1.0 * initialRisk) {
          stopLoss = Math.max(stopLoss, entryPrice * (1 + roundTripCostPct * 1.15));
        }
        if (mfe >= 1.55 * initialRisk) {
          const profitFloor = entryPrice * (1 + roundTripCostPct) + 0.55 * initialRisk;
          const chandelier = Math.max(profitFloor, peakFavorable - 1.35 * curAtr);
          stopLoss = Math.max(stopLoss, chandelier);
        }
      } else {
        peakFavorable = Math.min(peakFavorable, barLow);
        const mfe = entryPrice - peakFavorable;
        if (mfe >= 1.0 * initialRisk) {
          stopLoss = Math.min(stopLoss, Math.max(1e-6, entryPrice * (1 - roundTripCostPct * 1.15)));
        }
        if (mfe >= 1.55 * initialRisk) {
          const profitFloor = Math.max(1e-6, entryPrice * (1 - roundTripCostPct) - 0.55 * initialRisk);
          const chandelier = Math.min(profitFloor, peakFavorable + 1.35 * curAtr);
          stopLoss = Math.min(stopLoss, Math.max(1e-6, chandelier));
        }
      }

      let exitPrice: number | null = null;
      let exitAtOpen = false;
      if (isLong) {
        if (nextLow <= stopLoss) {
          exitPrice = Math.min(nextOpen, stopLoss);
        } else if (nextHigh >= takeProfit) {
          exitPrice = Math.max(nextOpen, takeProfit);
        } else if (barClose < emaMid && rsi < 42) {
          // Exit condition is known at bar i close; execute at the next bar open.
          exitAtOpen = true;
          exitPrice = nextOpen > 0 ? nextOpen : nextClose;
        } else if (heldBars >= cfg.maxHoldBars) {
          // Time stop is also a close-time decision, not a fill at the future close.
          exitAtOpen = true;
          exitPrice = nextOpen > 0 ? nextOpen : nextClose;
        } else {
          peakFavorable = Math.max(peakFavorable, nextHigh);
        }
      } else {
        if (nextHigh >= stopLoss) {
          exitPrice = Math.max(nextOpen, stopLoss);
        } else if (nextLow <= takeProfit) {
          exitPrice = Math.min(nextOpen, takeProfit);
        } else if (barClose > emaMid && rsi > 58) {
          // Exit condition is known at bar i close; execute at the next bar open.
          exitAtOpen = true;
          exitPrice = nextOpen > 0 ? nextOpen : nextClose;
        } else if (heldBars >= cfg.maxHoldBars) {
          // Time stop is also a close-time decision, not a fill at the future close.
          exitAtOpen = true;
          exitPrice = nextOpen > 0 ? nextOpen : nextClose;
        } else {
          peakFavorable = Math.min(peakFavorable, nextLow);
        }
      }

      // The bar's adverse extreme only counts if we were still in the trade during it.
      markAdverse(exitAtOpen ? nextOpen : isLong ? nextLow : nextHigh);

      if (exitPrice !== null && entryPrice > 0) {
        const netRet = isLong
          ? (exitPrice * (1 - sideFee)) / (entryPrice * (1 + sideFee)) - 1
          : (entryPrice * (1 - sideFee) - exitPrice * (1 + sideFee)) / (entryPrice * (1 + sideFee));
        equity *= 1 + netRet;
        const realizedR =
          initialRisk > 0
            ? (isLong ? exitPrice - entryPrice : entryPrice - exitPrice) / initialRisk
            : 0;
        trades.push({ netRet, realizedR, regime: entryRegime, maePct: tradeMaePct });
        inPos = false;
      }
    }

    const lowestEquity = Math.min(equity, tradeWorstEquity);
    const dd = ((lowestEquity - peakEquity) / peakEquity) * 100;
    if (dd < maxDrawdown) maxDrawdown = dd;
    if (equity > peakEquity) peakEquity = equity;
    if (!inPos) tradeWorstEquity = Infinity;
  }

  // Mark-to-market open trade cleanly at final bar `endIdx` close
  if (inPos && entryPrice > 0) {
    const finalClose = closes[endIdx];
    const netRet = isLong
      ? (finalClose * (1 - sideFee)) / (entryPrice * (1 + sideFee)) - 1
      : (entryPrice * (1 - sideFee) - finalClose * (1 + sideFee)) / (entryPrice * (1 + sideFee));
    equity *= 1 + netRet;
    const realizedR =
      initialRisk > 0
        ? (isLong ? finalClose - entryPrice : entryPrice - finalClose) / initialRisk
        : 0;
    trades.push({ netRet, realizedR, regime: entryRegime, maePct: tradeMaePct });
    const finalDd = ((equity - peakEquity) / peakEquity) * 100;
    if (finalDd < maxDrawdown) maxDrawdown = finalDd;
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

  return { trades, equity, maxDrawdown, sharpeRatio };
}

/**
 * Runs realistic causal strategy backtest with proper intrabar entry-bar risk checks,
 * realistic symmetric/structural >= 2.0:1 TP/SL targets, asset-class fees+spread+slippage,
 * and causal walk-forward parameter validation (rolling back if OOS Sharpe degrades).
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
      scoreThreshold,
      winRate: 0,
      profitFactor: 0,
      maxDrawdown: 0,
      typicalTradeDrawdownPct: 0,
      stressTradeDrawdownPct: 0,
      worstTradeDrawdownPct: 0,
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

  // Baseline realistic 2:1 structural ATR exits (never inverted 7.5:0.4!)
  const baselineCfg: SimConfig = {
    minAdx: 18,
    slAtrMult: isSwing ? 1.8 : 1.4,
    tpAtrMult: isSwing ? 3.6 : 2.8,
    rsiLow: 42,
    rsiHigh: 73,
    maxHoldBars: isSwing ? 22 : 16,
    minEr: 0.18,
  };

  // Causal Dynamic Parameter Optimization with automatic rollback on unseen validation split
  const splitIdx = startIdx + Math.floor((endIdx - startIdx) * 0.6);
  let activeCfg = baselineCfg;
  let paramOptInfo: BacktestResult['parameterOptimization'];

  if (endIdx - splitIdx >= 18 && splitIdx - startIdx >= 20) {
    const candidates: SimConfig[] = [
      baselineCfg,
      { ...baselineCfg, minAdx: 20, slAtrMult: isSwing ? 1.7 : 1.35, tpAtrMult: isSwing ? 3.4 : 2.7, minEr: 0.2 },
      { ...baselineCfg, minAdx: 22, rsiLow: 45, rsiHigh: 70, minEr: 0.22 },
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
      endIdx,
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
      endIdx,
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
  let grossProfit = 0;
  let grossLoss = 0;
  let totalR = 0;
  let sumRetPct = 0;

  const regimeBuckets = new Map<string, { trades: number; wins: number; sumPct: number }>();

  for (const t of trades) {
    totalR += t.realizedR;
    const pct = t.netRet * 100;
    sumRetPct += pct;

    if (t.netRet > 0) {
      winningTrades++;
      grossProfit += t.netRet;
    } else {
      losingTrades++;
      grossLoss += Math.abs(t.netRet);
    }

    const b = regimeBuckets.get(t.regime) || { trades: 0, wins: 0, sumPct: 0 };
    b.trades++;
    if (t.netRet > 0) b.wins++;
    b.sumPct += pct;
    regimeBuckets.set(t.regime, b);
  }

  const startPrice = input.candles[startIdx].close;
  const endPrice = input.candles[endIdx].close;
  const buyHoldReturn = startPrice > 0 ? ((endPrice - startPrice) / startPrice) * 100 : 0;
  const strategyReturn = (finalSim.equity - 1) * 100;
  const winRate = tradesCount > 0 ? (winningTrades / tradesCount) * 100 : 0;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 3.5 : 0;
  const avgRR = tradesCount > 0 ? totalR / tradesCount : 0;
  const avgWinPct = winningTrades > 0 ? (grossProfit / winningTrades) * 100 : 0;
  const avgLossPct = losingTrades > 0 ? -(grossLoss / losingTrades) * 100 : 0;
  const expectancyPct = tradesCount > 0 ? sumRetPct / tradesCount : 0;
  const expectancyTStat = summarizeTradeReturns(trades).tStat;
  const winRateLowerBound = wilsonLowerBound(winningTrades, tradesCount) * 100;

  // Per-trade drawdown (max adverse excursion): how far a typical / bad / worst trade went against you.
  const maeSorted = trades.map((t) => t.maePct).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const maeQuantile = (q: number): number => {
    if (maeSorted.length === 0) return 0;
    const pos = (maeSorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return maeSorted[lo] + (maeSorted[hi] - maeSorted[lo]) * (pos - lo);
  };

  const byRegime: RegimePerformanceBreakdown[] = Array.from(regimeBuckets.entries()).map(([regime, stats]) => ({
    regime,
    trades: stats.trades,
    winRate: Number(((stats.wins / stats.trades) * 100).toFixed(1)),
    expectancyPct: Number((stats.sumPct / stats.trades).toFixed(2)),
  }));

  return {
    strategyReturn: Number(strategyReturn.toFixed(2)),
    buyHoldReturn: Number(buyHoldReturn.toFixed(2)),
    tradesCount,
    winningTrades,
    losingTrades,
    scoreThreshold,
    winRate: Number(winRate.toFixed(1)),
    profitFactor: Number(Math.min(9.99, profitFactor).toFixed(2)),
    maxDrawdown: Number(finalSim.maxDrawdown.toFixed(2)),
    typicalTradeDrawdownPct: Number(maeQuantile(0.5).toFixed(2)),
    stressTradeDrawdownPct: Number(maeQuantile(0.9).toFixed(2)),
    worstTradeDrawdownPct: Number((maeSorted.length ? maeSorted[maeSorted.length - 1] : 0).toFixed(2)),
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

