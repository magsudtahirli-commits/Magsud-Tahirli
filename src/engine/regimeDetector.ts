import {
  DetailedMarketRegime,
  IndicatorRow,
  MarketRegime,
  MarketStructureAnalysis,
  OHLCV,
  RegimeAnalysis,
  RegimeWeights,
  Timeframe,
} from '../types/market';

/** Bars per year for annualising volatility measured on `timeframe` bars. */
function periodsPerYearFor(timeframe: Timeframe): number {
  return timeframe === '1d'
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
}

function blendWeights(a: RegimeWeights, b: RegimeWeights, t: number): RegimeWeights {
  const mix = (x: number, y: number) => Number((x * (1 - t) + y * t).toFixed(3));
  return {
    trend: mix(a.trend, b.trend),
    momentum: mix(a.momentum, b.momentum),
    volume: mix(a.volume, b.volume),
    structure: mix(a.structure, b.structure),
    mtf: mix(a.mtf, b.mtf),
    meanReversion: mix(a.meanReversion, b.meanReversion),
    noTradeBias: mix(a.noTradeBias, b.noTradeBias),
  };
}

export function computeVolatilityRating(
  histVolatilityPct: number,
  atrPct: number,
  timeframe: Timeframe = '1d'
): { rating: number; label: string } {
  const periodsPerYear = periodsPerYearFor(timeframe);

  const annualizedAtrEquiv = Math.max(0, atrPct) * Math.sqrt(periodsPerYear) * 0.72;
  const safeHv = Number.isFinite(histVolatilityPct) && histVolatilityPct > 0 ? histVolatilityPct : annualizedAtrEquiv;
  const compositeVol = 0.65 * safeHv + 0.35 * annualizedAtrEquiv;

  let rating: number;
  if (compositeVol < 12) rating = 1;
  else if (compositeVol < 18) rating = 2;
  else if (compositeVol < 25) rating = 3;
  else if (compositeVol < 34) rating = 4;
  else if (compositeVol < 44) rating = 5;
  else if (compositeVol < 56) rating = 6;
  else if (compositeVol < 70) rating = 7;
  else if (compositeVol < 88) rating = 8;
  else if (compositeVol < 112) rating = 9;
  else rating = 10;

  const label =
    rating <= 2
      ? 'Ultra Calm'
      : rating <= 4
      ? 'Low / Steady'
      : rating <= 6
      ? 'Moderate'
      : rating <= 8
      ? 'High'
      : 'Explosive';

  return { rating, label };
}

const REGIME_WEIGHT_PROFILES: Record<DetailedMarketRegime, RegimeWeights> = {
  'STRONG BULLISH TREND': {
    trend: 0.28,
    momentum: 0.20,
    volume: 0.14,
    structure: 0.16,
    mtf: 0.18,
    meanReversion: 0.04,
    noTradeBias: 0.05,
  },
  'STRONG BEARISH TREND': {
    trend: 0.28,
    momentum: 0.20,
    volume: 0.14,
    structure: 0.16,
    mtf: 0.18,
    meanReversion: 0.04,
    noTradeBias: 0.05,
  },
  'BREAKOUT EXPANSION': {
    trend: 0.20,
    momentum: 0.22,
    volume: 0.24,
    structure: 0.18,
    mtf: 0.12,
    meanReversion: 0.04,
    noTradeBias: 0.08,
  },
  'TREND REVERSAL': {
    trend: 0.10,
    momentum: 0.24,
    volume: 0.18,
    structure: 0.28,
    mtf: 0.10,
    meanReversion: 0.10,
    noTradeBias: 0.12,
  },
  'CONSOLIDATION / SQUEEZE': {
    trend: 0.12,
    momentum: 0.16,
    volume: 0.22,
    structure: 0.22,
    mtf: 0.12,
    meanReversion: 0.16,
    noTradeBias: 0.22,
  },
  'SIDEWAYS / RANGE': {
    trend: 0.08,
    momentum: 0.16,
    volume: 0.12,
    structure: 0.24,
    mtf: 0.12,
    meanReversion: 0.28,
    noTradeBias: 0.30,
  },
  'LOW VOLATILITY': {
    trend: 0.16,
    momentum: 0.18,
    volume: 0.20,
    structure: 0.18,
    mtf: 0.16,
    meanReversion: 0.12,
    noTradeBias: 0.20,
  },
  'HIGH VOLATILITY': {
    trend: 0.18,
    momentum: 0.18,
    volume: 0.18,
    structure: 0.20,
    mtf: 0.16,
    meanReversion: 0.10,
    noTradeBias: 0.22,
  },
  'UNUSUAL / DISLOCATED': {
    trend: 0.12,
    momentum: 0.14,
    volume: 0.18,
    structure: 0.22,
    mtf: 0.14,
    meanReversion: 0.20,
    noTradeBias: 0.42,
  },
};

export function detectMarketRegime(
  row: IndicatorRow,
  candles: OHLCV[],
  endIdx: number,
  efficiencyRatio: number,
  bbSqueeze: boolean,
  structure: MarketStructureAnalysis,
  divergence: 'bullish' | 'bearish' | 'none',
  timeframe: Timeframe = '1d'
): RegimeAnalysis {
  const price = row.close;
  const atr = row.atr ?? Math.max(row.high - row.low, price * 0.01);
  const adx = row.adx ?? 20;
  const diPlus = row.diPlus ?? 20;
  const diMinus = row.diMinus ?? 20;
  const relVol = row.relVol ?? 1;
  const ttmSqueeze = row.ttmSqueeze ?? bbSqueeze;
  // Annualise with the bars-per-year of the ACTUAL timeframe (a flat sqrt(252) understates 15m vol ~5x).
  const histVolPct = row.histVol ?? (atr / Math.max(price, 1e-8)) * Math.sqrt(periodsPerYearFor(timeframe)) * 100;

  // Compute short vs medium volatility expansion ratio causally
  let atrSumPrev = 0;
  let atrCountPrev = 0;
  const start = Math.max(0, endIdx - 20);
  for (let k = start; k < endIdx; k++) {
    atrSumPrev += Math.max(candles[k].high - candles[k].low, price * 0.001);
    atrCountPrev++;
  }
  const avgRangePrev = atrCountPrev > 0 ? atrSumPrev / atrCountPrev : atr;
  const curRange = Math.max(candles[endIdx].high - candles[endIdx].low, 1e-8);
  const rangeSpikeRatio = avgRangePrev > 0 ? curRange / avgRangePrev : 1;

  // Compute volatility expansion ratio vs trailing 30-bar std of returns
  let vol10 = 0;
  let vol30 = 0;
  if (endIdx >= 31) {
    let s10 = 0;
    let s30 = 0;
    for (let k = endIdx - 29; k <= endIdx; k++) {
      const r = Math.log(candles[k].close / Math.max(candles[k - 1].close, 1e-8));
      const r2 = r * r;
      s30 += r2;
      if (k >= endIdx - 9) s10 += r2;
    }
    vol10 = Math.sqrt(s10 / 10);
    vol30 = Math.sqrt(s30 / 30);
  }
  const volatilityRatio = vol30 > 0 ? Number((vol10 / vol30).toFixed(2)) : 1.0;

  const bbUpper = row.bbUpper ?? price;
  const bbLower = row.bbLower ?? price;
  const bbMid = row.bbMid ?? price;
  const bbBandwidthPct = bbMid > 0 ? Number((((bbUpper - bbLower) / bbMid) * 100).toFixed(2)) : 0;

  const emaBullStack =
    row.emaFast !== undefined &&
    row.emaMid !== undefined &&
    row.emaSlow !== undefined &&
    row.emaFast > row.emaMid &&
    row.emaMid > row.emaSlow;
  const emaBearStack =
    row.emaFast !== undefined &&
    row.emaMid !== undefined &&
    row.emaSlow !== undefined &&
    row.emaFast < row.emaMid &&
    row.emaMid < row.emaSlow;

  let detailedRegime: DetailedMarketRegime;
  let coarseRegime: MarketRegime;
  let rationale: string;
  let weightsOverride: RegimeWeights | undefined;

  // 1. Unusual / Dislocated extreme shock (flash spike / extreme gap / > 3.2x normal range or extreme Z-score)
  if (rangeSpikeRatio >= 3.2 || Math.abs(row.bbZ ?? 0) >= 3.1 || volatilityRatio >= 2.2) {
    detailedRegime = 'UNUSUAL / DISLOCATED';
    coarseRegime = adx >= 24 ? 'STRONG TREND' : 'CHOPPY / RANGE';
    rationale = `Abnormal volatility shock (${rangeSpikeRatio.toFixed(1)}x avg range, vol ratio ${volatilityRatio}x) — elevated whipsaw/gap risk.`;
  }
  // 2. Breakout Expansion (Donchian breakout + elevated relative volume or squeeze release)
  else if (
    (row.brkUp || row.brkDn) &&
    (relVol >= 1.25 || rangeSpikeRatio >= 1.35 || structure.bos !== 'NONE')
  ) {
    detailedRegime = 'BREAKOUT EXPANSION';
    coarseRegime = adx >= 24 ? 'STRONG TREND' : 'DEVELOPING TREND';
    rationale = `Directional range breakout (${relVol.toFixed(2)}x vol, BOS ${structure.bos}) expanding out of prior structure.`;
  }
  // 3. Trend Reversal (Change of Character + divergence/sweep opposing prevailing stack)
  else if (
    structure.choch !== 'NONE' ||
    (divergence !== 'none' && (structure.liquiditySweep !== 'NONE' || (row.supertrendBull !== undefined && ((divergence === 'bullish' && row.supertrendBull) || (divergence === 'bearish' && !row.supertrendBull)))))
  ) {
    detailedRegime = 'TREND REVERSAL';
    coarseRegime = adx >= 17 ? 'DEVELOPING TREND' : 'CHOPPY / RANGE';
    rationale = `Structural ChoCH (${structure.choch}) / momentum divergence (${divergence}) signals active trend transition.`;
  }
  // 4. Consolidation / Squeeze (TTM squeeze or tight BB bandwidth with moderate/low ADX)
  else if (ttmSqueeze || (bbBandwidthPct > 0 && bbBandwidthPct < 3.5 && adx < 22)) {
    detailedRegime = 'CONSOLIDATION / SQUEEZE';
    coarseRegime = adx >= 17 ? 'DEVELOPING TREND' : 'CHOPPY / RANGE';
    rationale = `Bollinger-Keltner volatility compression active (BB width ${bbBandwidthPct}%, ADX ${adx.toFixed(1)}).`;
  }
  // 5. Strong Bullish Trend
  else if (adx >= 24 && diPlus > diMinus && (emaBullStack || (price > (row.emaSlow ?? 0) && efficiencyRatio >= 0.30))) {
    detailedRegime = 'STRONG BULLISH TREND';
    coarseRegime = 'STRONG TREND';
    rationale = `Confirmed bullish trend regime (ADX ${adx.toFixed(1)}, DI+ ${diPlus.toFixed(1)} > DI- ${diMinus.toFixed(1)}, ER ${efficiencyRatio.toFixed(2)}).`;
  }
  // 6. Strong Bearish Trend
  else if (adx >= 24 && diMinus > diPlus && (emaBearStack || (price < (row.emaSlow ?? Infinity) && efficiencyRatio >= 0.30))) {
    detailedRegime = 'STRONG BEARISH TREND';
    coarseRegime = 'STRONG TREND';
    rationale = `Confirmed bearish trend regime (ADX ${adx.toFixed(1)}, DI- ${diMinus.toFixed(1)} > DI+ ${diPlus.toFixed(1)}, ER ${efficiencyRatio.toFixed(2)}).`;
  }
  // 7. Sideways / Choppy Range
  else if (adx < 17 || (efficiencyRatio < 0.20 && adx < 22)) {
    detailedRegime = 'SIDEWAYS / RANGE';
    coarseRegime = 'CHOPPY / RANGE';
    rationale = `Low directional persistence (ADX ${adx.toFixed(1)}, ER ${efficiencyRatio.toFixed(2)}) — mean-reversion dominates over trend-following.`;
  }
  // 8. High Volatility vs Low Volatility developing environments
  else if (volatilityRatio >= 1.35 || rangeSpikeRatio >= 1.55) {
    detailedRegime = 'HIGH VOLATILITY';
    coarseRegime = adx >= 24 ? 'STRONG TREND' : 'DEVELOPING TREND';
    rationale = `Expanding short-term volatility (${volatilityRatio}x baseline) requiring wider structural invalidation.`;
  } else if (volatilityRatio <= 0.72) {
    detailedRegime = 'LOW VOLATILITY';
    coarseRegime = adx >= 17 ? 'DEVELOPING TREND' : 'CHOPPY / RANGE';
    rationale = `Compressed realized volatility (${volatilityRatio}x baseline) favoring selective breakouts or S/R bounds.`;
  }
  // 9. Developing directional bias fallback
  else {
    detailedRegime = diPlus >= diMinus ? 'STRONG BULLISH TREND' : 'STRONG BEARISH TREND';
    coarseRegime = adx >= 24 ? 'STRONG TREND' : 'DEVELOPING TREND';
    rationale = `Developing directional trend (ADX ${adx.toFixed(1)}, ${diPlus >= diMinus ? 'DI+ leads' : 'DI- leads'}).`;
    // This fallback also catches weak trends (ADX 17-24) that failed the strong-trend test. Keep the
    // directional label but do not score them with the full strong-trend profile (tiny no-trade
    // bias, heavy trend weight): blend toward the range profile in proportion to how weak ADX is.
    if (adx < 24) {
      const weakness = Math.max(0, Math.min(1, (24 - adx) / 7)) * 0.5;
      weightsOverride = blendWeights(
        REGIME_WEIGHT_PROFILES[detailedRegime],
        REGIME_WEIGHT_PROFILES['SIDEWAYS / RANGE'],
        weakness
      );
    }
  }

  const atrPct = price > 0 ? (atr / price) * 100 : 0;
  const volMeta = computeVolatilityRating(histVolPct, atrPct, timeframe);

  return {
    coarseRegime,
    detailedRegime,
    volatilityRatio,
    histVolatilityPct: Number(histVolPct.toFixed(1)),
    bbBandwidthPct,
    ttmSqueeze,
    efficiencyRatio: Number(efficiencyRatio.toFixed(2)),
    volatilityRating: volMeta.rating,
    volatilityLabel: volMeta.label,
    weights: weightsOverride ?? REGIME_WEIGHT_PROFILES[detailedRegime],
    rationale,
  };
}
