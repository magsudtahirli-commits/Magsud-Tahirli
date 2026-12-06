import {
  EvaluationResult,
  ExecutionOrderType,
  FalseSignalReport,
  FibLevels,
  MarketStructureAnalysis,
  MarketType,
  OHLCV,
  OrderExecutionRecommendation,
  OrderExecutionZoneStrategy,
  ScreenerOrderTypeFilter,
  SetupType,
  SignalType,
  StructureZone,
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
  rsi?: number;
  marketStructure?: Pick<
    MarketStructureAnalysis,
    'demandZones' | 'supplyZones' | 'inDemandZone' | 'inSupplyZone'
  >;
  demandZones?: StructureZone[];
  supplyZones?: StructureZone[];
  inDemandZone?: boolean;
  inSupplyZone?: boolean;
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

function findContainingZone(zones: StructureZone[], price: number, pad: number): StructureZone | null {
  for (let i = zones.length - 1; i >= 0; i--) {
    const z = zones[i];
    if (price >= z.low - pad && price <= z.high + pad) {
      return z;
    }
  }
  return null;
}

/**
 * Determines order execution (MARKET / LIMIT / WAIT) using:
 * 1) RSI + Volume Profile POC + Demand/Supply Zone reversal rules when zone/RSI context is supplied:
 *    - Inside Demand/Supply Zone -> trend reversal (BUY in Demand, SELL in Supply; TP toward POC).
 *    - Outside zone (above or below) -> check RSI: Oversold (<=30) => BUY reversal TP @ POC,
 *      Overbought (>=70) => SELL reversal TP @ POC, otherwise WAIT.
 * 2) Structural Fib / EMA / VWAP / VP fallback for legacy callers without zone/RSI context.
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
    rsi,
    marketStructure,
    demandZones,
    supplyZones,
    inDemandZone,
    inSupplyZone,
    entryTimingLabel,
    entryConfluence = false,
    relVol = 1,
    bbSqueeze = false,
    volatilityRating,
    fib,
    vp,
    lastCandle,
  } = input;

  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(atr) || atr <= 0) {
    return {
      orderType: 'WAIT',
      action: 'WAIT',
      executionPrice: null,
      distancePct: null,
      limitRiskReward: null,
      pocTakeProfit: null,
      label: 'NO ORDER',
      instruction: 'WAIT · NO ORDER',
      reason: 'Insufficient price or volatility data — stand aside.',
    };
  }

  const dZones = demandZones ?? marketStructure?.demandZones ?? [];
  const sZones = supplyZones ?? marketStructure?.supplyZones ?? [];
  const hasZoneContext =
    marketStructure !== undefined ||
    demandZones !== undefined ||
    supplyZones !== undefined ||
    inDemandZone !== undefined ||
    inSupplyZone !== undefined;
  const hasRsi = typeof rsi === 'number' && Number.isFinite(rsi);
  const pocPrice = vp && Number.isFinite(vp.POC) && vp.POC > 0 ? Number(vp.POC.toFixed(4)) : null;

  // Evaluate RSI + Volume Profile POC + Demand/Supply Zone strategy whenever RSI and Zone/VP context exist
  if (hasRsi && (hasZoneContext || pocPrice !== null)) {
    const zonePad = Math.max(price * 0.002, 0.25 * atr);
    const activeDemand = findContainingZone(dZones, price, zonePad);
    const activeSupply = findContainingZone(sZones, price, zonePad);
    const isInDemand = Boolean(inDemandZone || marketStructure?.inDemandZone || activeDemand);
    const isInSupply = Boolean(inSupplyZone || marketStructure?.inSupplyZone || activeSupply);

    const pocBand = pocPrice !== null ? Math.max(0.25 * atr, pocPrice * 0.0025) : 0;
    const isInPoc = pocPrice !== null && Math.abs(price - pocPrice) <= pocBand;
    const hasOnlyVpZones = dZones.length === 0 && sZones.length === 0 && vp !== undefined && vp !== null;

    const rsiOversold = rsi! <= 30;
    const rsiOverbought = rsi! >= 70;
    const rsiState: 'OVERSOLD' | 'OVERBOUGHT' | 'NEUTRAL' = rsiOversold
      ? 'OVERSOLD'
      : rsiOverbought
      ? 'OVERBOUGHT'
      : 'NEUTRAL';

    const nearestDemand =
      activeDemand ??
      (dZones.length > 0
        ? [...dZones].sort((a, b) => Math.abs(price - a.mid) - Math.abs(price - b.mid))[0]
        : null);
    const nearestSupply =
      activeSupply ??
      (sZones.length > 0
        ? [...sZones].sort((a, b) => Math.abs(price - a.mid) - Math.abs(price - b.mid))[0]
        : null);

    // Determine whether price is below, above, or inside the active zone
    let priceLocation: OrderExecutionZoneStrategy['priceLocation'];
    if (isInDemand && (!isInSupply || rsi! <= 50 || (pocPrice !== null && pocPrice > price))) {
      priceLocation = 'IN_DEMAND';
    } else if (isInSupply) {
      priceLocation = 'IN_SUPPLY';
    } else if (hasOnlyVpZones && isInPoc) {
      priceLocation = 'IN_POC';
    } else if (
      (nearestDemand && price < nearestDemand.low - zonePad) ||
      (vp && price < vp.VAL - zonePad) ||
      (pocPrice !== null && !nearestSupply && price < pocPrice - pocBand)
    ) {
      priceLocation = 'BELOW_ZONE';
    } else if (
      (nearestSupply && price > nearestSupply.high + zonePad) ||
      (vp && price > vp.VAH + zonePad) ||
      (pocPrice !== null && !nearestDemand && price > pocPrice + pocBand)
    ) {
      priceLocation = 'ABOVE_ZONE';
    } else if (pocPrice !== null) {
      priceLocation = price < pocPrice ? 'BELOW_ZONE' : price > pocPrice ? 'ABOVE_ZONE' : 'IN_POC';
    } else {
      priceLocation = 'BETWEEN_ZONES';
    }

    const isSwing = tradeStyle === 'swing';
    const minDiscount = Math.max(price * 0.0015, (isSwing ? 0.18 : 0.1) * atr);
    const pocLabel = pocPrice !== null ? `$${formatExecPrice(pocPrice)}` : null;

    // 1. Inside Demand Zone -> Bullish Reversal (BUY)
    if (priceLocation === 'IN_DEMAND') {
      const zone = activeDemand ?? nearestDemand;
      const zLow = zone ? zone.low : entryZone ? Math.min(entryZone.low, entryZone.high) : price - 0.6 * atr;
      const zHigh = zone ? zone.high : entryZone ? Math.max(entryZone.low, entryZone.high) : price + 0.3 * atr;
      const zMid = zone ? zone.mid : (zLow + zHigh) / 2;
      const pocTakeProfit = pocPrice !== null && pocPrice > price + 0.15 * atr ? pocPrice : null;

      // Use LIMIT at Demand Zone mid if price sits near top edge of the zone; MARKET if deep in zone / turning up
      const bullishTurn = lastCandle ? lastCandle.close >= lastCandle.open : true;
      const useLimit = price > zMid + 0.25 * atr && (!bullishTurn || setupType === 'PULLBACK' || entryTimingLabel === 'EXTENDED / LATE');
      const limitAnchor = Math.min(price - minDiscount, Math.max(zLow, zMid));
      const orderType: ExecutionOrderType = useLimit && limitAnchor < price ? 'LIMIT' : 'MARKET';
      const executionPrice =
        orderType === 'MARKET' ? Number(price.toFixed(4)) : Number(limitAnchor.toFixed(4));
      const distancePct =
        orderType === 'MARKET' ? 0 : Number((((executionPrice - price) / price) * 100).toFixed(2));

      const effTp = pocTakeProfit ?? takeProfit;
      const effSl = stopLoss !== null && stopLoss < executionPrice ? stopLoss : Math.max(0.0001, zLow - 0.5 * atr);
      let limitRiskReward: number | null = null;
      if (effTp !== null && effTp > executionPrice && executionPrice > effSl) {
        limitRiskReward = Number(((effTp - executionPrice) / (executionPrice - effSl)).toFixed(2));
      }

      const summary = `In Demand Zone ($${formatExecPrice(zLow)}–$${formatExecPrice(zHigh)}) → Bullish Reversal BUY${
        pocTakeProfit ? ` · TP @ POC $${formatExecPrice(pocTakeProfit)}` : ''
      }`;
      return {
        orderType,
        action: 'BUY',
        executionPrice,
        distancePct,
        limitRiskReward,
        pocTakeProfit,
        zoneStrategy: {
          trigger: 'IN_DEMAND_ZONE',
          priceLocation,
          rsiState,
          rsiValue: Number(rsi!.toFixed(1)),
          pocPrice,
          activeZoneLow: Number(zLow.toFixed(4)),
          activeZoneHigh: Number(zHigh.toFixed(4)),
          summary,
        },
        label: orderType === 'MARKET' ? 'MARKET ORDER' : 'LIMIT ORDER',
        instruction:
          orderType === 'MARKET'
            ? `BUY MARKET @ $${formatExecPrice(executionPrice)}`
            : `BUY LIMIT @ $${formatExecPrice(executionPrice)}`,
        reason: `Price inside Demand Zone ($${formatExecPrice(zLow)}–$${formatExecPrice(zHigh)}) — bullish reversal setup (RSI ${rsi!.toFixed(
          1
        )})${pocTakeProfit ? `; TP at POC $${formatExecPrice(pocTakeProfit)}` : ''}.`,
      };
    }

    // 2. Inside Supply Zone -> Bearish Reversal (SELL)
    if (priceLocation === 'IN_SUPPLY') {
      const zone = activeSupply ?? nearestSupply;
      const zLow = zone ? zone.low : entryZone ? Math.min(entryZone.low, entryZone.high) : price - 0.3 * atr;
      const zHigh = zone ? zone.high : entryZone ? Math.max(entryZone.low, entryZone.high) : price + 0.6 * atr;
      const zMid = zone ? zone.mid : (zLow + zHigh) / 2;
      const pocTakeProfit = pocPrice !== null && pocPrice < price - 0.15 * atr ? pocPrice : null;

      const bearishTurn = lastCandle ? lastCandle.close <= lastCandle.open : true;
      const useLimit = price < zMid - 0.25 * atr && (!bearishTurn || setupType === 'PULLBACK' || entryTimingLabel === 'EXTENDED / LATE');
      const limitAnchor = Math.max(price + minDiscount, Math.min(zHigh, zMid));
      const orderType: ExecutionOrderType = useLimit && limitAnchor > price ? 'LIMIT' : 'MARKET';
      const executionPrice =
        orderType === 'MARKET' ? Number(price.toFixed(4)) : Number(limitAnchor.toFixed(4));
      const distancePct =
        orderType === 'MARKET' ? 0 : Number((((executionPrice - price) / price) * 100).toFixed(2));

      const effTp = pocTakeProfit ?? takeProfit;
      const effSl = stopLoss !== null && stopLoss > executionPrice ? stopLoss : zHigh + 0.5 * atr;
      let limitRiskReward: number | null = null;
      if (effTp !== null && effTp < executionPrice && effSl > executionPrice) {
        limitRiskReward = Number(((executionPrice - effTp) / (effSl - executionPrice)).toFixed(2));
      }

      const summary = `In Supply Zone ($${formatExecPrice(zLow)}–$${formatExecPrice(zHigh)}) → Bearish Reversal SELL${
        pocTakeProfit ? ` · TP @ POC $${formatExecPrice(pocTakeProfit)}` : ''
      }`;
      return {
        orderType,
        action: 'SELL',
        executionPrice,
        distancePct,
        limitRiskReward,
        pocTakeProfit,
        zoneStrategy: {
          trigger: 'IN_SUPPLY_ZONE',
          priceLocation,
          rsiState,
          rsiValue: Number(rsi!.toFixed(1)),
          pocPrice,
          activeZoneLow: Number(zLow.toFixed(4)),
          activeZoneHigh: Number(zHigh.toFixed(4)),
          summary,
        },
        label: orderType === 'MARKET' ? 'MARKET ORDER' : 'LIMIT ORDER',
        instruction:
          orderType === 'MARKET'
            ? `SELL MARKET @ $${formatExecPrice(executionPrice)}`
            : `SELL LIMIT @ $${formatExecPrice(executionPrice)}`,
        reason: `Price inside Supply Zone ($${formatExecPrice(zLow)}–$${formatExecPrice(zHigh)}) — bearish reversal setup (RSI ${rsi!.toFixed(
          1
        )})${pocTakeProfit ? `; TP at POC $${formatExecPrice(pocTakeProfit)}` : ''}.`,
      };
    }

    // 3. Outside Demand/Supply Zone -> Check RSI Oversold / Overbought
    if (rsiOversold) {
      // Oversold reversal -> BUY, TP at POC zone
      const pocTakeProfit = pocPrice !== null && pocPrice > price ? pocPrice : takeProfit;
      const stillFallingCandle = Boolean(lastCandle && lastCandle.close < lastCandle.open);
      const valTarget =
        vp && !vp.isTickEstimated && vp.VAL < price && vp.VAL >= price - 1.2 * atr ? vp.VAL : null;
      const rawLimit = valTarget ?? Math.max(price * 0.5, price - Math.max(minDiscount, 0.25 * atr));
      const orderType: ExecutionOrderType = stillFallingCandle ? 'LIMIT' : 'MARKET';
      const executionPrice =
        orderType === 'MARKET' ? Number(price.toFixed(4)) : Number(rawLimit.toFixed(4));
      const distancePct =
        orderType === 'MARKET' ? 0 : Number((((executionPrice - price) / price) * 100).toFixed(2));

      const effSl = stopLoss !== null && stopLoss < executionPrice ? stopLoss : Math.max(0.0001, executionPrice - 1.4 * atr);
      let limitRiskReward: number | null = null;
      if (pocTakeProfit !== null && pocTakeProfit > executionPrice && executionPrice > effSl) {
        limitRiskReward = Number(((pocTakeProfit - executionPrice) / (executionPrice - effSl)).toFixed(2));
      }

      const summary = `Outside Zone + RSI Oversold (${rsi!.toFixed(1)}) → Reversal BUY${
        pocLabel ? ` · TP @ POC ${pocLabel}` : ''
      }`;
      return {
        orderType,
        action: 'BUY',
        executionPrice,
        distancePct,
        limitRiskReward,
        pocTakeProfit: pocTakeProfit ?? null,
        zoneStrategy: {
          trigger: 'BELOW_ZONE_RSI_OVERSOLD',
          priceLocation,
          rsiState: 'OVERSOLD',
          rsiValue: Number(rsi!.toFixed(1)),
          pocPrice,
          activeZoneLow: nearestDemand ? Number(nearestDemand.low.toFixed(4)) : vp ? Number(vp.VAL.toFixed(4)) : null,
          activeZoneHigh: nearestDemand ? Number(nearestDemand.high.toFixed(4)) : vp ? Number(vp.VAH.toFixed(4)) : null,
          summary,
        },
        label: orderType === 'MARKET' ? 'MARKET ORDER' : 'LIMIT ORDER',
        instruction:
          orderType === 'MARKET'
            ? `BUY MARKET @ $${formatExecPrice(executionPrice)}`
            : `BUY LIMIT @ $${formatExecPrice(executionPrice)}`,
        reason: `Price outside zone with Oversold RSI (${rsi!.toFixed(1)} ≤ 30) — expect bullish reversal${
          pocTakeProfit ? ` with TP at POC ($${formatExecPrice(pocTakeProfit)})` : ''
        }.`,
      };
    }

    if (rsiOverbought) {
      // Overbought reversal -> SELL, TP at POC zone
      const pocTakeProfit = pocPrice !== null && pocPrice < price ? pocPrice : takeProfit;
      const stillRisingCandle = Boolean(lastCandle && lastCandle.close > lastCandle.open);
      const vahTarget =
        vp && !vp.isTickEstimated && vp.VAH > price && vp.VAH <= price + 1.2 * atr ? vp.VAH : null;
      const rawLimit = vahTarget ?? price + Math.max(minDiscount, 0.25 * atr);
      const orderType: ExecutionOrderType = stillRisingCandle ? 'LIMIT' : 'MARKET';
      const executionPrice =
        orderType === 'MARKET' ? Number(price.toFixed(4)) : Number(rawLimit.toFixed(4));
      const distancePct =
        orderType === 'MARKET' ? 0 : Number((((executionPrice - price) / price) * 100).toFixed(2));

      const effSl = stopLoss !== null && stopLoss > executionPrice ? stopLoss : executionPrice + 1.4 * atr;
      let limitRiskReward: number | null = null;
      if (pocTakeProfit !== null && pocTakeProfit < executionPrice && effSl > executionPrice) {
        limitRiskReward = Number(((executionPrice - pocTakeProfit) / (effSl - executionPrice)).toFixed(2));
      }

      const summary = `Outside Zone + RSI Overbought (${rsi!.toFixed(1)}) → Reversal SELL${
        pocLabel ? ` · TP @ POC ${pocLabel}` : ''
      }`;
      return {
        orderType,
        action: 'SELL',
        executionPrice,
        distancePct,
        limitRiskReward,
        pocTakeProfit: pocTakeProfit ?? null,
        zoneStrategy: {
          trigger: 'ABOVE_ZONE_RSI_OVERBOUGHT',
          priceLocation,
          rsiState: 'OVERBOUGHT',
          rsiValue: Number(rsi!.toFixed(1)),
          pocPrice,
          activeZoneLow: nearestSupply ? Number(nearestSupply.low.toFixed(4)) : vp ? Number(vp.VAL.toFixed(4)) : null,
          activeZoneHigh: nearestSupply ? Number(nearestSupply.high.toFixed(4)) : vp ? Number(vp.VAH.toFixed(4)) : null,
          summary,
        },
        label: orderType === 'MARKET' ? 'MARKET ORDER' : 'LIMIT ORDER',
        instruction:
          orderType === 'MARKET'
            ? `SELL MARKET @ $${formatExecPrice(executionPrice)}`
            : `SELL LIMIT @ $${formatExecPrice(executionPrice)}`,
        reason: `Price outside zone with Overbought RSI (${rsi!.toFixed(1)} ≥ 70) — expect bearish reversal${
          pocTakeProfit ? ` with TP at POC ($${formatExecPrice(pocTakeProfit)})` : ''
        }.`,
      };
    }

    // 4. Special fallback when no D&S zones exist and price is right at POC with directional signal
    if (priceLocation === 'IN_POC' && signal !== 'NEUTRAL / WAIT') {
      const dir = getSignalActionLabel(signal);
      if (dir.action !== 'WAIT') {
        const execPrice = Number(price.toFixed(4));
        const pocStrategy: OrderExecutionZoneStrategy = {
          trigger: 'IN_POC_ZONE',
          priceLocation: 'IN_POC',
          rsiState: 'NEUTRAL',
          rsiValue: Number(rsi!.toFixed(1)),
          pocPrice,
          activeZoneLow: vp ? Number(vp.VAL.toFixed(4)) : null,
          activeZoneHigh: vp ? Number(vp.VAH.toFixed(4)) : null,
          summary: `At POC Zone (${pocLabel ?? '-'}) → ${dir.action} Pivot Reversal`,
        };
        return {
          orderType: 'MARKET',
          action: dir.action,
          executionPrice: execPrice,
          distancePct: 0,
          limitRiskReward: null,
          pocTakeProfit: pocPrice,
          zoneStrategy: pocStrategy,
          label: 'MARKET ORDER',
          instruction: `${dir.signalWord} MARKET @ $${formatExecPrice(execPrice)}`,
          reason: `Price testing Volume Profile POC ($${formatExecPrice(pocPrice)}) with ${dir.action} confirmation.`,
        };
      }
    }

    // 5. Outside Zone & RSI is NOT Oversold/Overbought -> WAIT
    const refZone =
      priceLocation === 'BELOW_ZONE'
        ? nearestDemand ?? (vp ? { low: vp.VAL, high: vp.VAH } : null)
        : nearestSupply ?? nearestDemand ?? (vp ? { low: vp.VAL, high: vp.VAH } : null);
    const waitLocText =
      priceLocation === 'BELOW_ZONE'
        ? 'below zone'
        : priceLocation === 'ABOVE_ZONE'
        ? 'above zone'
        : 'outside Demand/Supply zone';

    return {
      orderType: 'WAIT',
      action: 'WAIT',
      executionPrice: null,
      distancePct: null,
      limitRiskReward: null,
      pocTakeProfit: pocPrice,
      zoneStrategy: {
        trigger: 'OUTSIDE_ZONE_RSI_NEUTRAL',
        priceLocation,
        rsiState: 'NEUTRAL',
        rsiValue: Number(rsi!.toFixed(1)),
        pocPrice,
        activeZoneLow: refZone ? Number(refZone.low.toFixed(4)) : null,
        activeZoneHigh: refZone ? Number(refZone.high.toFixed(4)) : null,
        summary: `Price ${waitLocText} & RSI neutral (${rsi!.toFixed(1)}) → WAIT`,
      },
      label: 'WAIT · NO ORDER',
      instruction: 'WAIT · RSI NEUTRAL',
      reason: `Price is ${waitLocText} and RSI (${rsi!.toFixed(
        1
      )}) is neither oversold (≤30) nor overbought (≥70) — wait for zone touch or RSI extreme${
        pocLabel ? ` (POC: ${pocLabel})` : ''
      }.`,
    };
  }

  // Fallback structural execution for callers that do not pass RSI / Zone context
  const { action, signalWord } = getSignalActionLabel(signal);

  if (action === 'WAIT' || !entryZone) {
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
      rsi: ev.marketStructure ? ev.rsi : undefined,
      marketStructure: ev.marketStructure,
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
    const matched =
      ev.signal === 'NEUTRAL / WAIT' && exec.orderType === 'WAIT' ? true : exec.orderType === 'MARKET';
    return {
      matched,
      resolvedLimitPrice: exec.executionPrice,
      resolvedInstruction: exec.instruction,
      resolvedDistancePct: exec.distancePct,
    };
  }

  // orderTypeFilter === 'limit'
  if (exec.action === 'WAIT' || exec.orderType === 'WAIT') {
    return {
      matched: false,
      resolvedLimitPrice: null,
      resolvedInstruction: exec.instruction || 'WAIT · NO ORDER',
      resolvedDistancePct: null,
    };
  }

  const isLong = exec.action === 'BUY';
  const { signalWord } = getSignalActionLabel(
    ev.signal !== 'NEUTRAL / WAIT'
      ? ev.signal
      : isLong
      ? 'BUY / BULLISH BIAS'
      : 'SELL / BEARISH BIAS'
  );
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

  const rawBase = rawCalibrated ?? rawTp1 ?? 0;

  const rawExt =
    rawCalibrated !== null
      ? rawTp2 !== null && rawTp2 > rawBase
        ? rawTp2
        : rawTp1 !== null && rawTp1 > rawBase
        ? rawTp1
        : null
      : rawTp2 !== null && rawTp2 > rawBase
      ? rawTp2
      : null;

  if (sign === 0 || rawBase <= 0) {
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
    subtext:
      parts.length > 0
        ? parts.join(' · ')
        : sign > 0
        ? 'Horizon-calibrated upside'
        : 'Horizon-calibrated downside',
  };
}

