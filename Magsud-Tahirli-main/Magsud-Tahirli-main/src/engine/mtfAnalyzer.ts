import {
  HTFBias,
  MarketStructureAnalysis,
  MarketType,
  MTFAnalysis,
  OHLCV,
  Timeframe,
  TimeframeBiasSnapshot,
} from '../types/market';

const TF_LADDER: Timeframe[] = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
type SnapshotFrame = Timeframe | '1w' | '1M';

function evaluateSliceSnapshot(
  candles: OHLCV[],
  startIdx: number,
  endIdx: number,
  timeframe: SnapshotFrame,
  role: TimeframeBiasSnapshot['role'],
  fromLiveFeed: boolean
): TimeframeBiasSnapshot | null {
  const count = endIdx - startIdx + 1;
  if (count < 12) return null;

  const len50 = Math.min(50, Math.max(25, Math.floor(count * 0.6)));
  const a9 = 2 / 10;
  const a21 = 2 / 22;
  const a50 = 2 / (len50 + 1);

  const c0 = candles[startIdx].close;
  let sum9 = 0, sum21 = 0, sum50 = 0;
  let e9 = c0, e21 = c0, e50 = c0;
  let e21Prev = c0;
  const prevIdx = Math.max(0, count - 3);

  for (let i = 0; i < count; i++) {
    const val = candles[startIdx + i].close;
    if (i < 9) {
      sum9 += val;
      e9 = sum9 / (i + 1);
    } else {
      e9 = a9 * val + (1 - a9) * e9;
    }
    if (i < 21) {
      sum21 += val;
      e21 = sum21 / (i + 1);
    } else {
      e21 = a21 * val + (1 - a21) * e21;
    }
    if (i < len50) {
      sum50 += val;
      e50 = sum50 / (i + 1);
    } else {
      e50 = a50 * val + (1 - a50) * e50;
    }
    if (i === prevIdx) {
      e21Prev = e21;
    }
  }

  const lastBar = candles[endIdx];
  const c = lastBar.close;
  let atrSum = 0;
  const last = count - 1;
  const atrWin = Math.min(10, last);
  for (let k = last - atrWin + 1; k <= last; k++) {
    const bar = candles[startIdx + k];
    const cPrev = k > 0 ? candles[startIdx + k - 1].close : bar.open;
    atrSum += Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - cPrev),
      Math.abs(bar.low - cPrev)
    );
  }
  const frameAtr = atrWin > 0 ? atrSum / atrWin : c * 0.01;
  const mid = (lastBar.high + lastBar.low) / 2;
  const supertrendBull = c > e21 && c >= mid - 0.5 * frameAtr;

  const slopeUp = e21 > e21Prev;
  const slopeDown = e21 < e21Prev;
  const bullAligned = c > e9 && e9 >= e21 && (e21 >= e50 || slopeUp);
  const bearAligned = c < e9 && e9 <= e21 && (e21 <= e50 || slopeDown);

  let bias: HTFBias = 'NEUTRAL';
  if (bullAligned || (c > e21 && (e21 > e50 || slopeUp))) bias = 'BULLISH';
  else if (bearAligned || (c < e21 && (e21 < e50 || slopeDown))) bias = 'BEARISH';

  const separationAtr = frameAtr > 0 ? Math.min(3, Math.abs(c - e21) / frameAtr) : 0;
  const emaAligned = bullAligned || bearAligned;
  const trendStrength = Math.round(
    Math.min(100, (bias === 'NEUTRAL' ? 25 : 50) + (emaAligned ? 25 : 0) + separationAtr * 8)
  );

  return {
    timeframe,
    role,
    bias,
    trendStrength,
    supertrendBull,
    emaAligned,
    fromLiveFeed,
  };
}

function evaluateResampledSnapshot(
  candles: OHLCV[],
  factor: number,
  timeframe: SnapshotFrame,
  role: TimeframeBiasSnapshot['role'],
  fromLiveFeed: boolean
): TimeframeBiasSnapshot | null {
  if (factor <= 1) {
    return evaluateSliceSnapshot(candles, 0, candles.length - 1, timeframe, role, fromLiveFeed);
  }
  const limit = candles.length - 1;
  if (limit < 0) return null;
  const totalRaw = limit + 1;
  const remainder = totalRaw % factor;
  const count = (remainder > 0 ? 1 : 0) + Math.floor(totalRaw / factor);
  if (count < 12) return null;

  const len50 = Math.min(50, Math.max(25, Math.floor(count * 0.6)));
  const a9 = 2 / 10;
  const a21 = 2 / 22;
  const a50 = 2 / (len50 + 1);

  let sum9 = 0, sum21 = 0, sum50 = 0;
  let e9 = 0, e21 = 0, e50 = 0;
  let e21Prev = 0;
  const prevIdx = Math.max(0, count - 3);
  const last = count - 1;
  const atrWin = Math.min(10, last);
  const atrStartIdx = last - atrWin + 1;

  // Keep only previous chunk close + last atrWin true-range contributions + final bar hi/lo/close
  let prevChunkClose = 0;
  let atrSum = 0;
  let lastChunkHi = 0;
  let lastChunkLo = 0;
  let lastChunkClose = 0;

  let b = 0;
  const processChunk = (cStart: number, cEnd: number) => {
    const val = candles[cEnd].close;
    let hi = -Infinity;
    let lo = Infinity;
    if (b >= atrStartIdx - 1) {
      for (let k = cStart; k <= cEnd; k++) {
        const ck = candles[k];
        if (ck.high > hi) hi = ck.high;
        if (ck.low < lo) lo = ck.low;
      }
    }

    if (b < 9) {
      sum9 += val;
      e9 = sum9 / (b + 1);
    } else {
      e9 = a9 * val + (1 - a9) * e9;
    }
    if (b < 21) {
      sum21 += val;
      e21 = sum21 / (b + 1);
    } else {
      e21 = a21 * val + (1 - a21) * e21;
    }
    if (b < len50) {
      sum50 += val;
      e50 = sum50 / (b + 1);
    } else {
      e50 = a50 * val + (1 - a50) * e50;
    }
    if (b === prevIdx) {
      e21Prev = e21;
    }

    if (b >= atrStartIdx) {
      const cPrev = b > 0 ? prevChunkClose : candles[cStart].open;
      atrSum += Math.max(hi - lo, Math.abs(hi - cPrev), Math.abs(lo - cPrev));
    }
    if (b === last) {
      lastChunkHi = hi;
      lastChunkLo = lo;
      lastChunkClose = val;
    }
    prevChunkClose = val;
    b++;
  };

  let i = remainder > 0 ? remainder : 0;
  if (remainder > 0) {
    processChunk(0, remainder - 1);
  }
  for (; i <= limit; i += factor) {
    processChunk(i, Math.min(limit, i + factor - 1));
  }

  const c = lastChunkClose;
  const frameAtr = atrWin > 0 ? atrSum / atrWin : c * 0.01;
  const mid = (lastChunkHi + lastChunkLo) / 2;
  const supertrendBull = c > e21 && c >= mid - 0.5 * frameAtr;

  const slopeUp = e21 > e21Prev;
  const slopeDown = e21 < e21Prev;
  const bullAligned = c > e9 && e9 >= e21 && (e21 >= e50 || slopeUp);
  const bearAligned = c < e9 && e9 <= e21 && (e21 <= e50 || slopeDown);

  let bias: HTFBias = 'NEUTRAL';
  if (bullAligned || (c > e21 && (e21 > e50 || slopeUp))) bias = 'BULLISH';
  else if (bearAligned || (c < e21 && (e21 < e50 || slopeDown))) bias = 'BEARISH';

  const separationAtr = frameAtr > 0 ? Math.min(3, Math.abs(c - e21) / frameAtr) : 0;
  const emaAligned = bullAligned || bearAligned;
  const trendStrength = Math.round(
    Math.min(100, (bias === 'NEUTRAL' ? 25 : 50) + (emaAligned ? 25 : 0) + separationAtr * 8)
  );

  return {
    timeframe,
    role,
    bias,
    trendStrength,
    supertrendBull,
    emaAligned,
    fromLiveFeed,
  };
}

/**
 * True OHLCV causal chunk aggregation (preserves open, max high, min low, close, sum volume).
 * Aligned cleanly from endIdx backwards so recent bar boundaries never peek ahead.
 */
export function resampleCandlesOHLCV(candles: OHLCV[], factor: number, endIdx?: number): OHLCV[] {
  const limit = endIdx !== undefined ? Math.min(candles.length - 1, endIdx) : candles.length - 1;
  if (limit < 0 || factor <= 1) return candles.slice(0, limit + 1);

  const count = limit + 1;
  const out: OHLCV[] = [];
  const remainder = count % factor;
  let i = remainder > 0 ? remainder : 0;

  if (remainder > 0) {
    let hi = -Infinity;
    let lo = Infinity;
    let vol = 0;
    for (let k = 0; k < remainder; k++) {
      if (candles[k].high > hi) hi = candles[k].high;
      if (candles[k].low < lo) lo = candles[k].low;
      vol += candles[k].volume;
    }
    out.push({
      time: candles[0].time,
      open: candles[0].open,
      high: hi,
      low: lo,
      close: candles[remainder - 1].close,
      volume: vol,
    });
  }

  for (; i <= limit; i += factor) {
    const end = Math.min(limit, i + factor - 1);
    let hi = -Infinity;
    let lo = Infinity;
    let vol = 0;
    for (let k = i; k <= end; k++) {
      if (candles[k].high > hi) hi = candles[k].high;
      if (candles[k].low < lo) lo = candles[k].low;
      vol += candles[k].volume;
    }
    out.push({
      time: candles[i].time,
      open: candles[i].open,
      high: hi,
      low: lo,
      close: candles[end].close,
      volume: vol,
    });
  }

  return out;
}

/**
 * Multi-Timeframe Analyzer spanning 1m -> 5m -> 15m -> 30m -> 1h -> 4h -> 1d.
 * Combines live companion feeds (if fetched) with true causal OHLCV resampling.
 */
export function analyzeMultiTimeframe(
  candles: OHLCV[],
  primaryTimeframe: Timeframe,
  market: MarketType = 'stocks',
  externalFeeds?: Partial<Record<Timeframe, OHLCV[]>>,
  structure?: MarketStructureAnalysis,
  divergence: 'bullish' | 'bearish' | 'none' = 'none'
): MTFAnalysis {
  const idx = TF_LADDER.indexOf(primaryTimeframe);
  const ltfTf: Timeframe | null = idx > 0 ? TF_LADDER[idx - 1] : null;
  const htfMidTf: SnapshotFrame =
    idx >= 0 && idx < TF_LADDER.length - 1 ? TF_LADDER[idx + 1] : '1w';
  const htfMacroTf: SnapshotFrame =
    idx >= 0 && idx < TF_LADDER.length - 2
      ? TF_LADDER[idx + 2]
      : idx === TF_LADDER.length - 2
      ? '1w'
      : '1M';

  const snapshots: TimeframeBiasSnapshot[] = [];

  // 1. LTF Entry Timing Frame (skip when primary is already lowest 1m frame)
  if (ltfTf) {
    const liveLtf = externalFeeds?.[ltfTf];
    if (liveLtf && liveLtf.length >= 25 && ltfTf !== primaryTimeframe) {
      const snap = evaluateSliceSnapshot(liveLtf, 0, liveLtf.length - 1, ltfTf, 'LTF', true);
      if (snap) snapshots.push(snap);
    } else if (candles.length >= 30) {
      const snap = evaluateSliceSnapshot(candles, candles.length - 30, candles.length - 1, ltfTf, 'LTF', false);
      if (snap) snapshots.push(snap);
    }
  }

  // 2. Primary Execution Frame
  const primarySnap = evaluateSliceSnapshot(candles, 0, candles.length - 1, primaryTimeframe, 'PRIMARY', true);
  if (primarySnap) snapshots.push(primarySnap);

  // 3. Intermediate Higher Timeframe (live feed or true causal OHLCV resample)
  const liveMid = htfMidTf !== '1w' ? externalFeeds?.[htfMidTf] : undefined;
  if (liveMid && liveMid.length >= 25 && htfMidTf !== primaryTimeframe) {
    const snap = evaluateSliceSnapshot(liveMid, 0, liveMid.length - 1, htfMidTf, 'HTF_MID', true);
    if (snap) snapshots.push(snap);
  } else {
    const factorMid =
      primaryTimeframe === '1m' ? 5 : primaryTimeframe === '5m' ? 3 : primaryTimeframe === '1h' ? 4 : 5;
    const snap = evaluateResampledSnapshot(candles, factorMid, htfMidTf, 'HTF_MID', false);
    if (snap) snapshots.push(snap);
  }

  // 4. Macro Higher Timeframe (live feed or causal OHLCV resample)
  const liveMacro =
    htfMacroTf !== '1w' && htfMacroTf !== '1M' ? externalFeeds?.[htfMacroTf] : undefined;
  if (liveMacro && liveMacro.length >= 25 && htfMacroTf !== htfMidTf) {
    const snap = evaluateSliceSnapshot(liveMacro, 0, liveMacro.length - 1, htfMacroTf, 'HTF_MACRO', true);
    if (snap) snapshots.push(snap);
  } else if (candles.length >= 150) {
    const factorMacro = primaryTimeframe === '1d' ? (market === 'crypto' ? 14 : 12) : market === 'crypto' ? 12 : 10;
    const snap = evaluateResampledSnapshot(candles, factorMacro, htfMacroTf, 'HTF_MACRO', false);
    if (snap) snapshots.push(snap);
  }

  // Weighted directional agreement across frames (HTF carries higher directional authority)
  const roleWeights: Record<TimeframeBiasSnapshot['role'], number> = {
    LTF: 0.15,
    PRIMARY: 0.30,
    HTF_MID: 0.32,
    HTF_MACRO: 0.23,
  };

  let weightedSum = 0;
  let totalW = 0;
  let bullCount = 0;
  let bearCount = 0;

  for (const s of snapshots) {
    const w = roleWeights[s.role] || 0.25;
    totalW += w;
    if (s.bias === 'BULLISH') {
      weightedSum += w * (0.6 + 0.4 * (s.trendStrength / 100));
      bullCount++;
    } else if (s.bias === 'BEARISH') {
      weightedSum -= w * (0.6 + 0.4 * (s.trendStrength / 100));
      bearCount++;
    }
  }

  const agreementScore = totalW > 0 ? Number(Math.max(-1, Math.min(1, weightedSum / totalW)).toFixed(2)) : 0;

  // Macro Bias prioritizes HTF_MID and HTF_MACRO when available
  const htfFrames = snapshots.filter((s) => s.role === 'HTF_MID' || s.role === 'HTF_MACRO');
  let htfNet = 0;
  for (const hf of htfFrames) {
    htfNet += hf.bias === 'BULLISH' ? 1 : hf.bias === 'BEARISH' ? -1 : 0;
  }

  let macroBias: HTFBias = 'NEUTRAL';
  if (htfFrames.length > 0) {
    if (htfNet > 0) macroBias = 'BULLISH';
    else if (htfNet < 0) macroBias = 'BEARISH';
    else if (Math.abs(agreementScore) >= 0.35) macroBias = agreementScore > 0 ? 'BULLISH' : 'BEARISH';
  } else if (primarySnap) {
    macroBias = primarySnap.bias;
  }

  const conflictDetected =
    (bullCount > 0 && bearCount > 0) ||
    (primarySnap !== null && macroBias !== 'NEUTRAL' && primarySnap.bias !== 'NEUTRAL' && primarySnap.bias !== macroBias);

  const confidencePenalty = conflictDetected
    ? htfFrames.some((f) => primarySnap && f.bias !== primarySnap.bias && f.bias !== 'NEUTRAL')
      ? 14
      : 7
    : 0;

  // Allow validated counter-trend reversals ONLY when structural ChoCH + Liquidity Sweep or RSI Divergence confirm
  const validatedReversalAllowed = Boolean(
    structure &&
      ((structure.choch === 'BULLISH' && (structure.liquiditySweep === 'BULLISH_SWEEP' || divergence === 'bullish')) ||
        (structure.choch === 'BEARISH' && (structure.liquiditySweep === 'BEARISH_SWEEP' || divergence === 'bearish')))
  );

  const tfListText = snapshots
    .map((s) => `${s.timeframe}:${s.bias === 'BULLISH' ? 'BULL' : s.bias === 'BEARISH' ? 'BEAR' : 'NEUT'}`)
    .join(' · ');
  const summary = conflictDetected
    ? validatedReversalAllowed
      ? `MTF divergence (${tfListText}) — validated ChoCH reversal override active`
      : `MTF conflict (${tfListText}) — confidence penalized -${confidencePenalty}%`
    : `MTF aligned ${macroBias} (${tfListText})`;

  return {
    timeframes: snapshots,
    macroBias,
    agreementScore,
    conflictDetected,
    confidencePenalty,
    validatedReversalAllowed,
    summary,
  };
}
