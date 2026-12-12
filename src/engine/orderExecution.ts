import { SignalType } from '../types/market';

export interface ProjectedMoveSummary {
  direction: 'UP' | 'DOWN' | 'FLAT';
  movePct: number;
  extendedMovePct: number | null;
  projectedPrice: number | null;
  extendedPrice: number | null;
  netEdgePct: number;
  headline: string;
  directionLabel: string;
  subtext: string;
}

/**
 * Computes signed projected % move and target price summary for a signal prioritizing the
 * horizon-calibrated expected move (`expectedMovePct`), with structural TP1/TP2 levels surfaced as target context.
 */
export function computeProjectedMove(input: {
  signal: SignalType;
  price?: number | null;
  tpPct?: number | null;
  tp2Pct?: number | null;
  expectedMovePct?: number | null;
  projectedPricePct?: number | null;
  potentialMaxMovePct?: number | null;
}): ProjectedMoveSummary {
  const validPrice =
    typeof input.price === 'number' && Number.isFinite(input.price) && input.price > 0
      ? input.price
      : null;

  const hasQuantForecast =
    typeof input.projectedPricePct === 'number' && Number.isFinite(input.projectedPricePct);
  const quantSigned = hasQuantForecast ? input.projectedPricePct! : 0;

  const isBuy = hasQuantForecast
    ? quantSigned > 0.05
    : input.signal === 'STRONG BUY' || input.signal === 'BUY / BULLISH BIAS';
  const isSell = hasQuantForecast
    ? quantSigned < -0.05
    : input.signal === 'STRONG SELL' || input.signal === 'SELL / BEARISH BIAS';
  const sign = isBuy ? 1 : isSell ? -1 : 0;

  const rawCalibrated = hasQuantForecast
    ? Math.abs(quantSigned) > 0.05
      ? Math.abs(quantSigned)
      : null
    : typeof input.expectedMovePct === 'number' &&
      Number.isFinite(input.expectedMovePct) &&
      input.expectedMovePct > 0
    ? input.expectedMovePct
    : null;

  const signalDir =
    input.signal === 'STRONG BUY' || input.signal === 'BUY / BULLISH BIAS'
      ? 1
      : input.signal === 'STRONG SELL' || input.signal === 'SELL / BEARISH BIAS'
      ? -1
      : 0;
  const targetsAligned = !hasQuantForecast || signalDir === sign;

  const rawPotMax =
    targetsAligned &&
    typeof input.potentialMaxMovePct === 'number' &&
    Number.isFinite(input.potentialMaxMovePct) &&
    input.potentialMaxMovePct > 0
      ? input.potentialMaxMovePct
      : null;

  const rawTp1 =
    targetsAligned &&
    typeof input.tpPct === 'number' &&
    Number.isFinite(input.tpPct) &&
    input.tpPct > 0
      ? input.tpPct
      : null;

  const rawTp2 =
    targetsAligned &&
    typeof input.tp2Pct === 'number' &&
    Number.isFinite(input.tp2Pct) &&
    input.tp2Pct > 0
      ? input.tp2Pct
      : null;

  const maxTargetRef = rawPotMax ?? rawTp2;
  const rawBase = rawCalibrated ?? (hasQuantForecast ? 0 : rawTp1 ?? 0);

  const rawExt =
    rawCalibrated !== null
      ? maxTargetRef !== null && maxTargetRef > rawBase
        ? maxTargetRef
        : rawTp1 !== null && rawTp1 > rawBase
        ? rawTp1
        : null
      : maxTargetRef !== null && maxTargetRef > rawBase
      ? maxTargetRef
      : null;

  if (sign === 0 || rawBase <= 0) {
    return {
      direction: 'FLAT',
      movePct: 0,
      extendedMovePct: null,
      projectedPrice: validPrice,
      extendedPrice: null,
      netEdgePct: 0,
      headline: '0.0%',
      directionLabel: 'Sideways / No Setup',
      subtext: 'Wait for directional confirmation',
    };
  }

  const movePct = Number((sign * Math.abs(rawBase)).toFixed(2));
  const extendedMovePct = rawExt !== null ? Number((sign * Math.abs(rawExt)).toFixed(2)) : null;
  const roundTargetPrice = (pct: number): number | null => {
    if (validPrice === null) return null;
    const raw = Math.max(0.0001, validPrice * (1 + pct / 100));
    return Number(raw.toFixed(validPrice >= 1 ? 4 : 6));
  };
  const projectedPrice = roundTargetPrice(movePct);
  const extendedPrice = extendedMovePct !== null ? roundTargetPrice(extendedMovePct) : null;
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
    projectedPrice,
    extendedPrice,
    netEdgePct,
    headline: fmt(movePct),
    directionLabel: sign > 0 ? 'Projected Upside' : 'Projected Downside',
    subtext:
      parts.length > 0
        ? parts.join(' · ')
        : hasQuantForecast
        ? sign > 0
          ? 'Multi-factor upside forecast'
          : 'Multi-factor downside forecast'
        : sign > 0
        ? 'Horizon-calibrated upside'
        : 'Horizon-calibrated downside',
  };
}
