import {
  EvaluationResult,
  ExecutionOrderType,
  FalseSignalReport,
  FibLevels,
  MarketType,
  OHLCV,
  OrderExecutionRecommendation,
  ScreenerOrderTypeFilter,
  SetupType,
  SignalType,
  TradeStyle,
  VolumeProfileResult,
} from '../types/market';

function formatExecPrice(x: number | null | undefined): string {
  if (x === undefined || x === null || !Number.isFinite(x)) return '-';
  const ax = Math.abs(x);
  if (ax >= 1000) return x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (ax >= 1) return x.toFixed(2);
  if (ax >= 0.01) return x.toFixed(4);
  return x.toFixed(6);
}

export interface ComputeOrderExecutionInput {
  price: number;
  atr: number;
  signal: SignalType;
  setupType: SetupType;
  tradeStyle: TradeStyle;
  market?: MarketType;
  entryZone: { low: number; high: number } | null;
  takeProfit: number | null;
  stopLoss: number | null;
  emaFast?: number;
  vwap?: number;
  entryTimingLabel?: FalseSignalReport['entryTimingLabel'];
  entryConfluence?: boolean;
  relVol?: number;
  bbSqueeze?: boolean;
  volatilityRating?: number;
  fib?: FibLevels | null;
  vp?: VolumeProfileResult | null;
  lastCandle?: Pick<OHLCV, 'open' | 'high' | 'low' | 'close'>;
}

function getSignalActionLabel(signal: SignalType): {
  action: 'BUY' | 'SELL' | 'WAIT';
  signalWord: string;
} {
  if (signal === 'STRONG BUY') return { action: 'BUY', signalWord: 'STRONG BUY' };
  if (signal === 'BUY / BULLISH BIAS') return { action: 'BUY', signalWord: 'BUY' };
  if (signal === 'STRONG SELL') return { action: 'SELL', signalWord: 'STRONG SELL' };
  if (signal === 'SELL / BEARISH BIAS') return { action: 'SELL', signalWord: 'SELL' };
  return { action: 'WAIT', signalWord: 'WAIT' };
}

/**
 * Determines whether a setup calls for immediate MARKET ORDER execution
 * or a disciplined pullback/bounce LIMIT ORDER at a specific structural entry price.
 */
export function computeOrderExecution(input: ComputeOrderExecutionInput): OrderExecutionRecommendation {
  const {
    price,
    atr,
    signal,
    setupType,
    tradeStyle,
    entryZone,
    takeProfit,
    stopLoss,
    emaFast,
    vwap,
    entryTimingLabel,
    entryConfluence = false,
    relVol = 1,
    bbSqueeze = false,
    volatilityRating,
    fib,
    vp,
  } = input;

  const { action, signalWord } = getSignalActionLabel(signal);

  if (action === 'WAIT' || !entryZone || !Number.isFinite(price) || price <= 0 || !Number.isFinite(atr) || atr <= 0) {
    return {
      orderType: 'WAIT',
      action: 'WAIT',
      executionPrice: null,
      distancePct: null,
      limitRiskReward: null,
      label: 'NO ORDER',
      instruction: 'WAIT · NO ORDER',
      reason: 'Neutral or unconfirmed setup — stand aside until edge aligns.',
    };
  }

  const isLong = action === 'BUY';
  const isSwing = tradeStyle === 'swing';
  const zoneLow = Math.min(entryZone.low, entryZone.high);
  const zoneHigh = Math.max(entryZone.low, entryZone.high);
  const zoneMid = (zoneLow + zoneHigh) / 2;

  // Compute ideal structural limit anchor strictly better than current market price
  // Incorporating Framework Entry levels: Fibonacci retracement (38.2/50/61.8%) + Volume Profile (POC/VAH/VAL)
  const minDiscount = Math.max(price * 0.0015, (isSwing ? 0.18 : 0.1) * atr);
  let rawLimitPrice: number;
  let limitAnchorLabel = '';
  const fibCandidates = fib
    ? [fib.levels['38.2'], fib.levels['50.0'], fib.levels['61.8']].filter(
        (v) => typeof v === 'number' && Number.isFinite(v)
      )
    : [];

  if (isLong) {
    const candidates = [zoneMid, zoneLow];
    if (emaFast && emaFast < price - minDiscount * 0.5 && emaFast >= zoneLow) candidates.push(emaFast);
    if (vwap && vwap < price - minDiscount * 0.5 && vwap >= zoneLow) candidates.push(vwap);
    const vpLongLevels =
      vp && !vp.isTickEstimated ? [vp.POC, vp.VAL].filter((v) => v < price - minDiscount * 0.5 && v >= zoneLow * 0.99) : [];
    const fibLongLevels = fibCandidates.filter((v) => v < price - minDiscount * 0.5 && v >= zoneLow * 0.99);
    for (const v of vpLongLevels) candidates.push(v);
    for (const v of fibLongLevels) candidates.push(v);
    if (vpLongLevels.length > 0 && fibLongLevels.length > 0) limitAnchorLabel = 'Fib + VP POC/VAL';
    else if (vpLongLevels.length > 0) limitAnchorLabel = 'VP POC/VAL';
    else if (fibLongLevels.length > 0) limitAnchorLabel = 'Fib retracement';

    const preferred = candidates.reduce((sum, v) => sum + v, 0) / candidates.length;
    const upperCap = price - minDiscount;
    const lowerFloor = stopLoss !== null ? Math.max(zoneLow, stopLoss + 0.25 * atr) : zoneLow;
    rawLimitPrice = Math.min(upperCap, Math.max(lowerFloor, preferred));
    if (rawLimitPrice >= price) {
      rawLimitPrice = Math.max(price * 0.5, price - minDiscount);
    }
  } else {
    const candidates = [zoneMid, zoneHigh];
    if (emaFast && emaFast > price + minDiscount * 0.5 && emaFast <= zoneHigh) candidates.push(emaFast);
    if (vwap && vwap > price + minDiscount * 0.5 && vwap <= zoneHigh) candidates.push(vwap);
    const vpShortLevels =
      vp && !vp.isTickEstimated ? [vp.POC, vp.VAH].filter((v) => v > price + minDiscount * 0.5 && v <= zoneHigh * 1.01) : [];
    const fibShortLevels = fibCandidates.filter((v) => v > price + minDiscount * 0.5 && v <= zoneHigh * 1.01);
    for (const v of vpShortLevels) candidates.push(v);
    for (const v of fibShortLevels) candidates.push(v);
    if (vpShortLevels.length > 0 && fibShortLevels.length > 0) limitAnchorLabel = 'Fib + VP POC/VAH';
    else if (vpShortLevels.length > 0) limitAnchorLabel = 'VP POC/VAH';
    else if (fibShortLevels.length > 0) limitAnchorLabel = 'Fib retracement';

    const preferred = candidates.reduce((sum, v) => sum + v, 0) / candidates.length;
    const lowerCap = price + minDiscount;
    const upperCeil = stopLoss !== null ? Math.min(zoneHigh, stopLoss - 0.25 * atr) : zoneHigh;
    rawLimitPrice = Math.max(lowerCap, Math.min(upperCeil, preferred));
    if (rawLimitPrice <= price) {
      rawLimitPrice = price + minDiscount;
    }
  }

  // Determine MARKET vs LIMIT order execution
  const inEntryZone = price >= zoneLow && price <= zoneHigh;
  const distToZoneMidAtr = Math.abs(price - zoneMid) / atr;
  const distFromAnchor = isLong
    ? emaFast && emaFast > 0
      ? (price - emaFast) / atr
      : distToZoneMidAtr
    : emaFast && emaFast > 0
    ? (emaFast - price) / atr
    : distToZoneMidAtr;

  const isCalmForEntry = !isLong || volatilityRating === undefined || volatilityRating <= 6;

  const isImmediateBreakout =
    (setupType === 'BREAKOUT' || entryTimingLabel === 'BREAKOUT TRIGGER' || bbSqueeze) &&
    distFromAnchor <= 1.25 &&
    (bbSqueeze ? relVol >= 1.1 : relVol >= 1.25) &&
    isCalmForEntry &&
    entryTimingLabel !== 'EXTENDED / LATE' &&
    entryTimingLabel !== 'BLOCKED';

  const maxZoneMidAtr = setupType === 'BREAKOUT' ? 0.65 : 0.95;
  const maxAnchorAtr = setupType === 'BREAKOUT' ? 1.1 : 1.55;
  const isActionableInZone =
    inEntryZone &&
    distToZoneMidAtr <= maxZoneMidAtr &&
    (distFromAnchor <= maxAnchorAtr || (relVol >= 1.35 && distFromAnchor <= maxAnchorAtr + 0.3)) &&
    isCalmForEntry &&
    entryTimingLabel !== 'EXTENDED / LATE' &&
    entryTimingLabel !== 'BLOCKED';

  const orderType: ExecutionOrderType =
    entryTimingLabel === 'EXTENDED / LATE' || entryTimingLabel === 'BLOCKED'
      ? 'LIMIT'
      : isImmediateBreakout || isActionableInZone
      ? 'MARKET'
      : 'LIMIT';

  const executionPrice =
    orderType === 'MARKET'
      ? Number(price.toFixed(4))
      : Number(rawLimitPrice.toFixed(4));

  const distancePct =
    orderType === 'MARKET'
      ? 0
      : Number((((executionPrice - price) / price) * 100).toFixed(2));

  let limitRiskReward: number | null = null;
  if (takeProfit !== null && stopLoss !== null) {
    const reward = isLong ? takeProfit - executionPrice : executionPrice - takeProfit;
    const risk = isLong ? executionPrice - stopLoss : stopLoss - executionPrice;
    if (reward > 0 && risk > 0) {
      limitRiskReward = Number((reward / risk).toFixed(2));
    }
  }

  let reason: string;
  if (orderType === 'MARKET') {
    if (isImmediateBreakout) {
      reason = `Breakout trigger with ${relVol.toFixed(1)}x volume inside active zone — execute at Market.`;
    } else if (entryConfluence) {
      reason = `Price already inside Fib + Value Area confluence zone — execute immediately at Market.`;
    } else if (setupType === 'PULLBACK' || setupType === 'REVERSAL') {
      reason = `Price arrived inside optimal ${setupType.toLowerCase()} entry zone — execute at Market now.`;
    } else {
      reason = `Inside active entry zone near structural anchor — execute at Market price now.`;
    }
  } else {
    const pctLabel =
      distancePct !== null
        ? `${distancePct > 0 ? '+' : ''}${distancePct}% vs mkt`
        : 'pullback';
    const anchorSuffix = limitAnchorLabel ? ` (${limitAnchorLabel})` : '';
    if (entryTimingLabel === 'EXTENDED / LATE') {
      reason = `Price stretched above trigger — place ${action} Limit at $${formatExecPrice(executionPrice)}${anchorSuffix} (${pctLabel}).`;
    } else if (setupType === 'PULLBACK') {
      reason = `Pullback setup — rest ${action} Limit at $${formatExecPrice(executionPrice)}${anchorSuffix} (${pctLabel}) for optimal R:R.`;
    } else {
      reason = `Wait for ${isLong ? 'dip' : 'bounce'} inside entry zone — ${action} Limit at $${formatExecPrice(executionPrice)}${anchorSuffix} (${pctLabel}).`;
    }
  }

  return {
    orderType,
    action,
    executionPrice,
    distancePct,
    limitRiskReward,
    label: orderType === 'MARKET' ? 'MARKET ORDER' : 'LIMIT ORDER',
    instruction:
      orderType === 'MARKET'
        ? `${signalWord} MARKET @ $${formatExecPrice(executionPrice)}`
        : `${signalWord} LIMIT @ $${formatExecPrice(executionPrice)}`,
    reason,
  };
}

export interface ScreenerOrderMatchResult {
  matched: boolean;
  resolvedLimitPrice: number | null;
  resolvedInstruction: string;
  resolvedDistancePct: number | null;
}

/**
 * Evaluates whether an analyzed asset matches the Screener's Order Type option
 * ('all' | 'market' | 'limit') and optional Target Limit Price ($).
 */
export function evaluateScreenerOrderMatch(
  ev: EvaluationResult,
  orderTypeFilter: ScreenerOrderTypeFilter = 'all',
  targetLimitPrice?: number
): ScreenerOrderMatchResult {
  const exec =
    ev.orderExecution ??
    computeOrderExecution({
      price: ev.price,
      atr: ev.atr,
      signal: ev.signal,
      setupType: ev.setupType,
      tradeStyle: ev.tradeStyle,
      market: ev.market,
      entryZone: ev.entryZone,
      takeProfit: ev.takeProfit,
      stopLoss: ev.stopLoss,
      emaFast: ev.indicators?.[ev.indicators.length - 1]?.emaFast,
      vwap: ev.vwap,
      entryTimingLabel: ev.falseSignalReport?.entryTimingLabel,
      entryConfluence: ev.entryConfluence,
      relVol: ev.relVol,
      bbSqueeze: ev.bbSqueeze,
      volatilityRating: ev.volatilityRating,
      fib: ev.fib,
      vp: ev.vp,
    });

  if (orderTypeFilter === 'all') {
    return {
      matched: true,
      resolvedLimitPrice: exec.executionPrice,
      resolvedInstruction: exec.instruction,
      resolvedDistancePct: exec.distancePct,
    };
  }

  if (orderTypeFilter === 'market') {
    const matched = ev.signal === 'NEUTRAL / WAIT' ? true : exec.orderType === 'MARKET';
    return {
      matched,
      resolvedLimitPrice: exec.executionPrice,
      resolvedInstruction: exec.instruction,
      resolvedDistancePct: exec.distancePct,
    };
  }

  // orderTypeFilter === 'limit'
  if (ev.signal === 'NEUTRAL / WAIT') {
    return {
      matched: false,
      resolvedLimitPrice: null,
      resolvedInstruction: 'WAIT · NO ORDER',
      resolvedDistancePct: null,
    };
  }

  const isLong = ev.signal === 'STRONG BUY' || ev.signal === 'BUY / BULLISH BIAS';
  const { signalWord } = getSignalActionLabel(ev.signal);
  const hasSpecificPrice =
    typeof targetLimitPrice === 'number' && Number.isFinite(targetLimitPrice) && targetLimitPrice > 0;

  if (!hasSpecificPrice) {
    const matched = exec.orderType === 'LIMIT';
    return {
      matched,
      resolvedLimitPrice: exec.executionPrice,
      resolvedInstruction: `${signalWord} @ $${formatExecPrice(exec.executionPrice)} Limit`,
      resolvedDistancePct: exec.distancePct,
    };
  }

  // User specified an explicit Limit Price (e.g., "STRONG BUY at $150.00"):
  // Match directional signals where targetLimitPrice is a valid reachable Limit entry without crossing Stop Loss.
  const limitTarget = targetLimitPrice!;
  const zoneLow = ev.entryZone ? Math.min(ev.entryZone.low, ev.entryZone.high) : ev.price * 0.92;
  const zoneHigh = ev.entryZone ? Math.max(ev.entryZone.low, ev.entryZone.high) : ev.price * 1.08;

  let validLimitTarget = false;
  if (isLong) {
    const aboveStop = ev.stopLoss === null || limitTarget > ev.stopLoss * 1.005;
    const reachableFromMarket = limitTarget <= ev.price * 1.03 && limitTarget >= ev.price * 0.78;
    const nearStructure = limitTarget >= zoneLow * 0.92 && limitTarget <= Math.max(zoneHigh * 1.04, ev.price * 1.02);
    validLimitTarget = aboveStop && reachableFromMarket && nearStructure;
  } else {
    const belowStop = ev.stopLoss === null || limitTarget < ev.stopLoss * 0.995;
    const reachableFromMarket = limitTarget >= ev.price * 0.97 && limitTarget <= ev.price * 1.22;
    const nearStructure = limitTarget <= zoneHigh * 1.08 && limitTarget >= Math.min(zoneLow * 0.96, ev.price * 0.98);
    validLimitTarget = belowStop && reachableFromMarket && nearStructure;
  }

  const distPct = Number((((limitTarget - ev.price) / ev.price) * 100).toFixed(2));
  return {
    matched: validLimitTarget,
    resolvedLimitPrice: Number(limitTarget.toFixed(4)),
    resolvedInstruction: `${signalWord} @ $${formatExecPrice(limitTarget)} Limit`,
    resolvedDistancePct: distPct,
  };
}

export interface ProjectedMoveSummary {
  direction: 'UP' | 'DOWN' | 'FLAT';
  movePct: number;
  extendedMovePct: number | null;
  netEdgePct: number;
  headline: string;
  directionLabel: string;
  subtext: string;
}

/**
 * Computes signed projected % move summary for a signal prioritizing the horizon-calibrated
 * expected move (`expectedMovePct`), with structural TP1/TP2 levels surfaced as target context.
 */
export function computeProjectedMove(input: {
  signal: SignalType;
  tpPct?: number | null;
  tp2Pct?: number | null;
  expectedMovePct?: number | null;
  fallbackMovePct?: number | null;
}): ProjectedMoveSummary {
  const isBuy = input.signal === 'STRONG BUY' || input.signal === 'BUY / BULLISH BIAS';
  const isSell = input.signal === 'STRONG SELL' || input.signal === 'SELL / BEARISH BIAS';
  const sign = isBuy ? 1 : isSell ? -1 : 0;

  const rawCalibrated =
    typeof input.expectedMovePct === 'number' && Number.isFinite(input.expectedMovePct) && input.expectedMovePct > 0
      ? input.expectedMovePct
      : null;

  const rawTp1 =
    typeof input.tpPct === 'number' && Number.isFinite(input.tpPct) && input.tpPct > 0
      ? input.tpPct
      : null;

  const rawTp2 =
    typeof input.tp2Pct === 'number' && Number.isFinite(input.tp2Pct) && input.tp2Pct > 0
      ? input.tp2Pct
      : null;

  // A zero fallback is meaningful: after estimated costs, the baseline may
  // not leave a positive move. Preserve that zero instead of reverting to a
  // gross TP percentage.
  const rawFallback =
    typeof input.fallbackMovePct === 'number' && Number.isFinite(input.fallbackMovePct) && input.fallbackMovePct >= 0
      ? input.fallbackMovePct
      : null;

  // Prefer an aligned ML forecast. When ML abstains, use the separately
  // identified volatility baseline. TP1 remains a legacy fallback only when
  // no volatility baseline was supplied by the evaluator.
  const rawBase = rawCalibrated ?? (rawFallback !== null ? rawFallback : rawTp1 ?? 0);
  const usedVolatilityFallback = rawCalibrated === null && rawFallback !== null && rawFallback > 0;

  if (sign === 0) {
    return {
      direction: 'FLAT',
      movePct: 0,
      extendedMovePct: null,
      netEdgePct: 0,
      headline: '0.0%',
      directionLabel: 'Sideways / No Setup',
      subtext: 'Wait for directional confirmation',
    };
  }

  if (rawBase <= 0) {
    return {
      direction: 'FLAT',
      movePct: 0,
      extendedMovePct: null,
      netEdgePct: 0,
      headline: '0.0%',
      directionLabel: 'No Cost-Adjusted Move',
      subtext: 'Estimated horizon movement does not clear round-trip costs; technical signal is shown separately',
    };
  }

  const extensionCandidates = [rawTp1, rawTp2].filter(
    (value): value is number => value !== null && value > rawBase
  );
  const rawExt = extensionCandidates.length > 0 ? Math.max(...extensionCandidates) : null;

  const movePct = Number((sign * Math.abs(rawBase)).toFixed(2));
  const extendedMovePct = rawExt !== null ? Number((sign * Math.abs(rawExt)).toFixed(2)) : null;
  const netEdgePct = rawCalibrated !== null ? Number((sign * Math.abs(rawCalibrated)).toFixed(2)) : 0;
  const fmt = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;

  const parts: string[] = [];
  if (rawCalibrated !== null) {
    if (rawTp1 !== null) {
      parts.push(`TP1 ${fmt(sign * Math.abs(rawTp1))}`);
    }
    if (rawTp2 !== null && (rawTp1 === null || rawTp2 > rawTp1)) {
      parts.push(`TP2 ${fmt(sign * Math.abs(rawTp2))}`);
    }
  } else if (extendedMovePct !== null) {
    parts.push(`${sign > 0 ? 'Up to' : 'Down to'} ${fmt(extendedMovePct)}`);
  }

  return {
    direction: sign > 0 ? 'UP' : 'DOWN',
    movePct,
    extendedMovePct,
    netEdgePct,
    headline: fmt(movePct),
    directionLabel: sign > 0 ? 'Projected Upside' : 'Projected Downside',
    subtext: usedVolatilityFallback
      ? `Volatility-based horizon estimate; direction follows the technical signal${parts.length > 0 ? ` · ${parts.join(' · ')}` : ''}`
      : parts.length > 0
        ? parts.join(' · ')
        : sign > 0
        ? 'Horizon-calibrated upside'
        : 'Horizon-calibrated downside',
  };
}

