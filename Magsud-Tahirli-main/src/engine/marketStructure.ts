import {
  ChartPatternSignal,
  MarketStructureAnalysis,
  OHLCV,
  StructureZone,
} from '../types/market';

interface SwingPivot {
  idx: number;
  price: number;
}

function detectChartPatternsAt(
  candles: OHLCV[],
  endIdx: number,
  swingHighs: SwingPivot[],
  swingLows: SwingPivot[],
  safeAtr: number,
  hasRealVolume: boolean,
  relVol: number
): ChartPatternSignal[] {
  const patterns: ChartPatternSignal[] = [];
  if (endIdx < 20) return patterns;

  const cur = candles[endIdx];
  const prev = candles[endIdx - 1];
  const price = cur.close;
  const barRange = Math.max(cur.high - cur.low, 1e-8);
  const closePos = (cur.close - cur.low) / barRange; // 0 = low, 1 = high
  const strongVol = !hasRealVolume || relVol >= 1.25;
  const passableVol = !hasRealVolume || relVol >= 1.1;
  const bullBreakoutBar = cur.close > prev.close && closePos >= 0.55;
  const bearBreakoutBar = cur.close < prev.close && closePos <= 0.45;

  const pushPattern = (
    name: string,
    bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL',
    didBreakout: boolean,
    neckline: number | undefined,
    baseConfidence: number
  ) => {
    const dirCloseOk = bias === 'BULLISH' ? bullBreakoutBar : bias === 'BEARISH' ? bearBreakoutBar : true;
    let status: ChartPatternSignal['status'] = 'FORMING';
    let volumeConfirmed = false;
    let confidence = baseConfidence;

    if (didBreakout) {
      if (passableVol && dirCloseOk) {
        status = 'BREAKOUT_CONFIRMED';
        volumeConfirmed = strongVol;
        confidence = Math.min(95, baseConfidence + (strongVol ? 14 : 6));
      } else {
        status = 'UNCONFIRMED_LOW_VOL';
        volumeConfirmed = false;
        confidence = Math.max(30, baseConfidence - 18);
      }
    }

    patterns.push({
      name,
      bias,
      status,
      neckline: neckline !== undefined ? Number(neckline.toFixed(4)) : undefined,
      confidence,
      volumeConfirmed,
    });
  };

  // 1. Double Bottom (W) & Double Top (M)
  if (swingLows.length >= 2) {
    const l2 = swingLows[swingLows.length - 1];
    const l1 = swingLows[swingLows.length - 2];
    if (l2.idx - l1.idx >= 5 && endIdx - l2.idx <= 25) {
      const diff = Math.abs(l2.price - l1.price);
      if (diff <= Math.max(0.85 * safeAtr, l1.price * 0.018)) {
        let midPeak = -Infinity;
        for (let k = l1.idx + 1; k < l2.idx; k++) {
          if (candles[k].high > midPeak) midPeak = candles[k].high;
        }
        if (midPeak > Math.max(l1.price, l2.price) + 0.9 * safeAtr) {
          const brokeOut = price > midPeak && prev.close <= midPeak * 1.005;
          const bouncing = price >= l2.price && price <= midPeak && cur.close > cur.open;
          if (brokeOut || bouncing) {
            pushPattern('Double Bottom', 'BULLISH', brokeOut, midPeak, brokeOut ? 76 : 64);
          }
        }
      }
    }
  }

  if (swingHighs.length >= 2) {
    const h2 = swingHighs[swingHighs.length - 1];
    const h1 = swingHighs[swingHighs.length - 2];
    if (h2.idx - h1.idx >= 5 && endIdx - h2.idx <= 25) {
      const diff = Math.abs(h2.price - h1.price);
      if (diff <= Math.max(0.85 * safeAtr, h1.price * 0.018)) {
        let midTrough = Infinity;
        for (let k = h1.idx + 1; k < h2.idx; k++) {
          if (candles[k].low < midTrough) midTrough = candles[k].low;
        }
        if (midTrough < Math.min(h1.price, h2.price) - 0.9 * safeAtr) {
          const brokeDown = price < midTrough && prev.close >= midTrough * 0.995;
          const rejecting = price <= h2.price && price >= midTrough && cur.close < cur.open;
          if (brokeDown || rejecting) {
            pushPattern('Double Top', 'BEARISH', brokeDown, midTrough, brokeDown ? 76 : 64);
          }
        }
      }
    }
  }

  // 2. Head & Shoulders / Inverse Head & Shoulders
  if (swingHighs.length >= 3) {
    const rs = swingHighs[swingHighs.length - 1];
    const head = swingHighs[swingHighs.length - 2];
    const ls = swingHighs[swingHighs.length - 3];
    if (
      endIdx - rs.idx <= 22 &&
      head.price > ls.price + 0.6 * safeAtr &&
      head.price > rs.price + 0.6 * safeAtr &&
      Math.abs(ls.price - rs.price) <= Math.max(1.2 * safeAtr, head.price * 0.025)
    ) {
      let leftNeck = Infinity;
      let rightNeck = Infinity;
      for (let k = ls.idx + 1; k < head.idx; k++) leftNeck = Math.min(leftNeck, candles[k].low);
      for (let k = head.idx + 1; k < rs.idx; k++) rightNeck = Math.min(rightNeck, candles[k].low);
      const neckline = (leftNeck + rightNeck) / 2;
      if (Number.isFinite(neckline) && price <= rs.price) {
        const brokeDown = price < neckline && prev.close >= neckline * 0.996;
        pushPattern('Head & Shoulders', 'BEARISH', brokeDown, neckline, brokeDown ? 78 : 65);
      }
    }
  }

  if (swingLows.length >= 3) {
    const rs = swingLows[swingLows.length - 1];
    const head = swingLows[swingLows.length - 2];
    const ls = swingLows[swingLows.length - 3];
    if (
      endIdx - rs.idx <= 22 &&
      head.price < ls.price - 0.6 * safeAtr &&
      head.price < rs.price - 0.6 * safeAtr &&
      Math.abs(ls.price - rs.price) <= Math.max(1.2 * safeAtr, head.price * 0.025)
    ) {
      let leftNeck = -Infinity;
      let rightNeck = -Infinity;
      for (let k = ls.idx + 1; k < head.idx; k++) leftNeck = Math.max(leftNeck, candles[k].high);
      for (let k = head.idx + 1; k < rs.idx; k++) rightNeck = Math.max(rightNeck, candles[k].high);
      const neckline = (leftNeck + rightNeck) / 2;
      if (Number.isFinite(neckline) && price >= rs.price) {
        const brokeOut = price > neckline && prev.close <= neckline * 1.004;
        pushPattern('Inverse Head & Shoulders', 'BULLISH', brokeOut, neckline, brokeOut ? 78 : 65);
      }
    }
  }

  // 3. Triangles & Wedges (requires >= 2 recent highs & >= 2 recent lows)
  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const h2 = swingHighs[swingHighs.length - 1];
    const h1 = swingHighs[swingHighs.length - 2];
    const l2 = swingLows[swingLows.length - 1];
    const l1 = swingLows[swingLows.length - 2];

    if (endIdx - Math.min(h1.idx, l1.idx) <= 55 && Math.max(h2.idx, l2.idx) >= endIdx - 22) {
      const highsFlat = Math.abs(h2.price - h1.price) <= 0.65 * safeAtr;
      const lowsFlat = Math.abs(l2.price - l1.price) <= 0.65 * safeAtr;
      const highsFalling = h2.price < h1.price - 0.35 * safeAtr;
      const highsRising = h2.price > h1.price + 0.35 * safeAtr;
      const lowsRising = l2.price > l1.price + 0.35 * safeAtr;
      const lowsFalling = l2.price < l1.price - 0.35 * safeAtr;

      const resLvl = Math.max(h1.price, h2.price);
      const supLvl = Math.min(l1.price, l2.price);

      if (highsFlat && lowsRising && price >= l2.price * 0.99) {
        const brokeOut = price > resLvl && prev.close <= resLvl * 1.003;
        pushPattern('Ascending Triangle', 'BULLISH', brokeOut, resLvl, brokeOut ? 77 : 66);
      } else if (lowsFlat && highsFalling && price <= h2.price * 1.01) {
        const brokeDown = price < supLvl && prev.close >= supLvl * 0.997;
        pushPattern('Descending Triangle', 'BEARISH', brokeDown, supLvl, brokeDown ? 77 : 66);
      } else if (highsFalling && lowsRising) {
        const apexCompression = Math.abs(h2.price - l2.price) < Math.abs(h1.price - l1.price) * 0.82;
        if (apexCompression) {
          const brokeUp = price > h2.price && prev.close <= h2.price * 1.003;
          const brokeDn = price < l2.price && prev.close >= l2.price * 0.997;
          if (brokeUp) {
            pushPattern('Symmetrical Triangle', 'BULLISH', true, h2.price, 74);
          } else if (brokeDn) {
            pushPattern('Symmetrical Triangle', 'BEARISH', true, l2.price, 74);
          } else if (price >= l2.price && price <= h2.price) {
            pushPattern('Symmetrical Triangle', 'NEUTRAL', false, undefined, 60);
          }
        }
      } else if (highsFalling && lowsFalling && l2.price - l1.price > (h2.price - h1.price) * 1.15) {
        // Falling wedge (bullish reversal breakout when closing above descending upper line)
        const brokeUp = price > h2.price && prev.close <= h2.price * 1.003;
        pushPattern('Falling Wedge', 'BULLISH', brokeUp, h2.price, brokeUp ? 75 : 62);
      } else if (highsRising && lowsRising && h2.price - h1.price < (l2.price - l1.price) * 0.85) {
        // Rising wedge (bearish breakdown when closing below rising lower line)
        const brokeDn = price < l2.price && prev.close >= l2.price * 0.997;
        pushPattern('Rising Wedge', 'BEARISH', brokeDn, l2.price, brokeDn ? 75 : 62);
      }
    }
  }

  // 4. Bull Flag & Bear Flag (strong 5-10 bar pole + tight shallow 3-8 bar flag breakout)
  if (endIdx >= 18) {
    const poleStart = endIdx - 14;
    const flagStart = endIdx - 6;
    const poleMove = candles[flagStart].close - candles[poleStart].open;
    let flagHigh = -Infinity;
    let flagLow = Infinity;
    for (let k = flagStart; k < endIdx; k++) {
      if (candles[k].high > flagHigh) flagHigh = candles[k].high;
      if (candles[k].low < flagLow) flagLow = candles[k].low;
    }
    const flagRange = Math.max(0, flagHigh - flagLow);

    if (poleMove >= 2.2 * safeAtr && flagRange <= poleMove * 0.55) {
      const retrace = candles[flagStart].high - flagLow;
      if (retrace <= poleMove * 0.5) {
        const brokeUp = price > flagHigh && prev.close <= flagHigh * 1.002;
        if (brokeUp || (price >= flagLow && price <= flagHigh * 1.01)) {
          pushPattern('Bull Flag', 'BULLISH', brokeUp, flagHigh, brokeUp ? 78 : 65);
        }
      }
    } else if (-poleMove >= 2.2 * safeAtr && flagRange <= Math.abs(poleMove) * 0.55) {
      const retrace = flagHigh - candles[flagStart].low;
      if (retrace <= Math.abs(poleMove) * 0.5) {
        const brokeDn = price < flagLow && prev.close >= flagLow * 0.998;
        if (brokeDn || (price <= flagHigh && price >= flagLow * 0.99)) {
          pushPattern('Bear Flag', 'BEARISH', brokeDn, flagLow, brokeDn ? 78 : 65);
        }
      }
    }
  }

  // 5. Cup & Handle (30-60 bar U-base + tight upper handle breakout)
  if (endIdx >= 42) {
    const baseStart = Math.max(0, endIdx - 50);
    const handleStart = endIdx - 10;
    let leftRim = -Infinity;
    let baseLow = Infinity;
    let handleHigh = -Infinity;
    let handleLow = Infinity;
    for (let k = baseStart; k < baseStart + 12; k++) leftRim = Math.max(leftRim, candles[k].high);
    for (let k = baseStart + 8; k < handleStart; k++) baseLow = Math.min(baseLow, candles[k].low);
    for (let k = handleStart; k < endIdx; k++) {
      handleHigh = Math.max(handleHigh, candles[k].high);
      handleLow = Math.min(handleLow, candles[k].low);
    }
    const cupDepth = leftRim - baseLow;
    const handleDepth = handleHigh - handleLow;
    if (
      cupDepth >= 2.5 * safeAtr &&
      leftRim > 0 &&
      cupDepth / leftRim <= 0.35 &&
      handleHigh <= leftRim * 1.02 &&
      handleHigh >= leftRim - 0.35 * cupDepth &&
      handleDepth <= 0.38 * cupDepth
    ) {
      const rim = Math.max(leftRim, handleHigh);
      const brokeOut = price > rim && prev.close <= rim * 1.003;
      if (brokeOut || price >= handleLow) {
        pushPattern('Cup & Handle', 'BULLISH', brokeOut, rim, brokeOut ? 77 : 63);
      }
    }
  }

  // 6. Inside-Bar Volatility Coil Breakout
  if (endIdx >= 3) {
    const mother = candles[endIdx - 2];
    const inside = candles[endIdx - 1];
    if (inside.high <= mother.high && inside.low >= mother.low) {
      if (cur.close > mother.high && prev.close <= mother.high) {
        pushPattern('Inside-Bar Coil Breakout', 'BULLISH', true, mother.high, 73);
      } else if (cur.close < mother.low && prev.close >= mother.low) {
        pushPattern('Inside-Bar Coil Breakdown', 'BEARISH', true, mother.low, 73);
      }
    }
  }

  // Sort highest confidence & confirmed breakouts first
  patterns.sort((a, b) => {
    const aRank = (a.status === 'BREAKOUT_CONFIRMED' ? 100 : a.status === 'FORMING' ? 25 : 0) + a.confidence;
    const bRank = (b.status === 'BREAKOUT_CONFIRMED' ? 100 : b.status === 'FORMING' ? 25 : 0) + b.confidence;
    return bRank - aRank;
  });

  return patterns.slice(0, 4);
}

/**
 * Strictly causal Market Structure engine evaluated up to bar `endIdx`.
 * Fractal pivots require `rightBars` confirmation bars strictly `<= endIdx` (ZERO future leakage).
 */
export function analyzeMarketStructureAt(
  candles: OHLCV[],
  endIdx: number,
  atr: number,
  lookback: number = 100,
  hasRealVolume: boolean = true,
  relVol: number = 1.0
): MarketStructureAnalysis {
  const n = Math.min(candles.length, endIdx + 1);
  if (n < 15) {
    return {
      swingTrend: 'MIXED_RANGE',
      bos: 'NONE',
      choch: 'NONE',
      liquiditySweep: 'NONE',
      falseBreakout: 'NONE',
      nearestSupport: null,
      nearestResistance: null,
      distToSupportAtr: null,
      distToResistanceAtr: null,
      demandZones: [],
      supplyZones: [],
      buySideLiquidityZones: [],
      sellSideLiquidityZones: [],
      chartPatterns: [],
      activeChartPattern: null,
      inDemandZone: false,
      inSupplyZone: false,
      lastSwingHigh: null,
      lastSwingLow: null,
    };
  }

  const pivotSpan = n >= 70 ? 4 : 3;
  const leftBars = pivotSpan;
  const rightBars = pivotSpan;
  const start = Math.max(leftBars, endIdx - lookback);
  const maxPivotIdx = endIdx - rightBars;
  const price = candles[endIdx].close;
  const safeAtr = atr > 0 ? atr : Math.max(candles[endIdx].high - candles[endIdx].low, price * 0.01);

  const swingHighs: SwingPivot[] = [];
  const swingLows: SwingPivot[] = [];

  for (let i = start; i <= maxPivotIdx; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    let isHigh = true;
    let isLow = true;

    for (let k = i - leftBars; k <= i + rightBars; k++) {
      if (k === i || k < 0 || k > endIdx) continue;
      if (candles[k].high > h) isHigh = false;
      if (candles[k].low < l) isLow = false;
      if (!isHigh && !isLow) break;
    }

    if (isHigh) swingHighs.push({ idx: i, price: h });
    if (isLow) swingLows.push({ idx: i, price: l });
  }

  const lastSH = swingHighs.length > 0 ? swingHighs[swingHighs.length - 1] : null;
  const prevSH = swingHighs.length > 1 ? swingHighs[swingHighs.length - 2] : null;
  const lastSL = swingLows.length > 0 ? swingLows[swingLows.length - 1] : null;
  const prevSL = swingLows.length > 1 ? swingLows[swingLows.length - 2] : null;

  // Higher Highs / Higher Lows vs Lower Highs / Lower Lows
  let swingTrend: 'BULLISH_HH_HL' | 'BEARISH_LH_LL' | 'MIXED_RANGE' = 'MIXED_RANGE';
  if (lastSH && prevSH && lastSL && prevSL) {
    const hh = lastSH.price > prevSH.price * 1.001;
    const hl = lastSL.price > prevSL.price * 1.001;
    const lh = lastSH.price < prevSH.price * 0.999;
    const ll = lastSL.price < prevSL.price * 0.999;

    if (hh && hl) swingTrend = 'BULLISH_HH_HL';
    else if (lh && ll) swingTrend = 'BEARISH_LH_LL';
    else if (hh && price > lastSL.price) swingTrend = 'BULLISH_HH_HL';
    else if (ll && price < lastSH.price) swingTrend = 'BEARISH_LH_LL';
  }

  // Fresh Break of Structure (BOS) & Change of Character (ChoCH) — must cross cleanly within last 3 bars and still hold
  let bos: 'BULLISH' | 'BEARISH' | 'NONE' = 'NONE';
  let choch: 'BULLISH' | 'BEARISH' | 'NONE' = 'NONE';

  const preWindowIdx = Math.max(0, endIdx - 3);
  const curBarRange = Math.max(candles[endIdx].high - candles[endIdx].low, 1e-8);
  const curClosePos = (candles[endIdx].close - candles[endIdx].low) / curBarRange;

  if (lastSH && endIdx - lastSH.idx <= 45) {
    const brokeUpRecently =
      price > lastSH.price + 0.05 * safeAtr &&
      candles[preWindowIdx].close <= lastSH.price * 1.002 &&
      curClosePos >= 0.45;
    if (brokeUpRecently) {
      if (swingTrend === 'BEARISH_LH_LL') {
        choch = 'BULLISH';
      } else {
        bos = 'BULLISH';
      }
    }
  }
  if (lastSL && endIdx - lastSL.idx <= 45) {
    const brokeDnRecently =
      price < lastSL.price - 0.05 * safeAtr &&
      candles[preWindowIdx].close >= lastSL.price * 0.998 &&
      curClosePos <= 0.55;
    if (brokeDnRecently) {
      if (swingTrend === 'BULLISH_HH_HL') {
        choch = 'BEARISH';
      } else {
        bos = 'BEARISH';
      }
    }
  }

  // Liquidity Sweep detection on latest 2 bars (stop run piercing swing then snapping back inside)
  let liquiditySweep: 'BULLISH_SWEEP' | 'BEARISH_SWEEP' | 'NONE' = 'NONE';
  for (let k = Math.max(0, endIdx - 1); k <= endIdx; k++) {
    const bar = candles[k];
    if (lastSL && bar.low < lastSL.price && bar.close > lastSL.price) {
      liquiditySweep = 'BULLISH_SWEEP';
    }
    if (lastSH && bar.high > lastSH.price && bar.close < lastSH.price) {
      liquiditySweep = 'BEARISH_SWEEP';
    }
  }

  // False Breakout detection (recent bar closed or wicked through Donchian/swing level, now failing back inside)
  let falseBreakout: 'FAILED_BULL_BREAKOUT' | 'FAILED_BEAR_BREAKDOWN' | 'NONE' = 'NONE';
  if (endIdx >= 22) {
    let prior20High = -Infinity;
    let prior20Low = Infinity;
    for (let k = endIdx - 22; k < endIdx - 2; k++) {
      if (candles[k].high > prior20High) prior20High = candles[k].high;
      if (candles[k].low < prior20Low) prior20Low = candles[k].low;
    }
    const prevBar = candles[endIdx - 1];
    const curBar = candles[endIdx];
    if (
      (prevBar.high > prior20High || prevBar.close > prior20High) &&
      curBar.close < prior20High &&
      curBar.close < prevBar.close
    ) {
      falseBreakout = 'FAILED_BULL_BREAKOUT';
    }
    if (
      (prevBar.low < prior20Low || prevBar.close < prior20Low) &&
      curBar.close > prior20Low &&
      curBar.close > prevBar.close
    ) {
      falseBreakout = 'FAILED_BEAR_BREAKDOWN';
    }
  }

  // Cluster S/R & Liquidity Pool levels within 0.65 * ATR
  const clusterLevels = (pivots: SwingPivot[]): StructureZone[] => {
    const zones: StructureZone[] = [];
    const tol = 0.65 * safeAtr;
    for (const p of pivots) {
      const match = zones.find((z) => Math.abs(z.mid - p.price) <= tol);
      if (match) {
        match.low = Math.min(match.low, p.price);
        match.high = Math.max(match.high, p.price);
        match.mid = (match.low + match.high) / 2;
        match.touches++;
        match.strength = Math.min(100, 35 + match.touches * 28);
      } else {
        zones.push({
          low: p.price - 0.15 * safeAtr,
          high: p.price + 0.15 * safeAtr,
          mid: p.price,
          touches: 1,
          strength: 35,
        });
      }
    }
    return zones;
  };

  const supportZones = clusterLevels(swingLows);
  const resistanceZones = clusterLevels(swingHighs);

  const buySideLiquidityZones = resistanceZones
    .filter((z) => z.mid > price * 0.998)
    .sort((a, b) => a.mid - b.mid)
    .slice(0, 3);
  const sellSideLiquidityZones = supportZones
    .filter((z) => z.mid < price * 1.002)
    .sort((a, b) => b.mid - a.mid)
    .slice(0, 3);

  let nearestSupport: number | null = null;
  let nearestResistance: number | null = null;

  for (const s of supportZones) {
    if (s.mid < price && (nearestSupport === null || s.mid > nearestSupport)) {
      nearestSupport = s.mid;
    }
  }
  for (const r of resistanceZones) {
    if (r.mid > price && (nearestResistance === null || r.mid < nearestResistance)) {
      nearestResistance = r.mid;
    }
  }

  const distToSupportAtr =
    nearestSupport !== null ? Number(((price - nearestSupport) / safeAtr).toFixed(2)) : null;
  const distToResistanceAtr =
    nearestResistance !== null ? Number(((nearestResistance - price) / safeAtr).toFixed(2)) : null;

  // Supply & Demand Order Blocks (last opposing candle before >= 1.45x ATR displacement move)
  const demandZones: StructureZone[] = [];
  const supplyZones: StructureZone[] = [];
  const zoneStart = Math.max(1, endIdx - 50);

  let avgVolWindow = 0;
  if (hasRealVolume) {
    const vStart = Math.max(0, endIdx - 20);
    let sumV = 0;
    for (let k = vStart; k <= endIdx; k++) sumV += candles[k].volume;
    avgVolWindow = sumV / Math.max(1, endIdx - vStart + 1);
  }

  for (let i = zoneStart; i <= endIdx - 2; i++) {
    const base = candles[i];
    const disp1 = candles[i + 1];
    const disp2 = candles[i + 2];
    const dispVolBoost =
      hasRealVolume && avgVolWindow > 0 && Math.max(disp1.volume, disp2.volume) >= avgVolWindow * 1.15 ? 12 : 0;

    // Demand: bearish candle followed by strong bullish impulse not yet invalidated
    if (base.close < base.open && disp2.close - base.open >= 1.45 * safeAtr) {
      let invalidated = false;
      let touches = 1;
      for (let k = i + 2; k <= endIdx; k++) {
        if (candles[k].close < base.low) {
          invalidated = true;
          break;
        }
        if (k > i + 3 && candles[k].low <= Math.max(base.open, base.close) && candles[k].close >= base.low) {
          touches++;
        }
      }
      if (!invalidated && base.high < price * 1.03) {
        demandZones.push({
          low: base.low,
          high: Math.max(base.open, base.close),
          mid: (base.low + Math.max(base.open, base.close)) / 2,
          touches: Math.min(4, touches),
          strength: Math.min(95, 72 + dispVolBoost + Math.min(10, (touches - 1) * 5)),
        });
      }
    }

    // Supply: bullish candle followed by strong bearish impulse not yet invalidated
    if (base.close > base.open && base.open - disp2.close >= 1.45 * safeAtr) {
      let invalidated = false;
      let touches = 1;
      for (let k = i + 2; k <= endIdx; k++) {
        if (candles[k].close > base.high) {
          invalidated = true;
          break;
        }
        if (k > i + 3 && candles[k].high >= Math.min(base.open, base.close) && candles[k].close <= base.high) {
          touches++;
        }
      }
      if (!invalidated && base.low > price * 0.97) {
        supplyZones.push({
          low: Math.min(base.open, base.close),
          high: base.high,
          mid: (Math.min(base.open, base.close) + base.high) / 2,
          touches: Math.min(4, touches),
          strength: Math.min(95, 72 + dispVolBoost + Math.min(10, (touches - 1) * 5)),
        });
      }
    }
  }

  const recentDemand = demandZones.slice(-3);
  const recentSupply = supplyZones.slice(-3);
  const zonePad = 0.25 * safeAtr;
  const inDemandZone = recentDemand.some((z) => price >= z.low - zonePad && price <= z.high + zonePad);
  const inSupplyZone = recentSupply.some((z) => price >= z.low - zonePad && price <= z.high + zonePad);

  const chartPatterns = detectChartPatternsAt(
    candles,
    endIdx,
    swingHighs,
    swingLows,
    safeAtr,
    hasRealVolume,
    relVol
  );
  const activeChartPattern =
    chartPatterns.length > 0
      ? `${chartPatterns[0].name} (${
          chartPatterns[0].status === 'BREAKOUT_CONFIRMED'
            ? chartPatterns[0].volumeConfirmed
              ? 'Vol-Confirmed Breakout'
              : 'Breakout'
            : chartPatterns[0].status === 'UNCONFIRMED_LOW_VOL'
            ? 'Low-Vol Fakeout Risk'
            : 'Forming'
        })`
      : null;

  return {
    swingTrend,
    bos,
    choch,
    liquiditySweep,
    falseBreakout,
    nearestSupport,
    nearestResistance,
    distToSupportAtr,
    distToResistanceAtr,
    demandZones: recentDemand,
    supplyZones: recentSupply,
    buySideLiquidityZones,
    sellSideLiquidityZones,
    chartPatterns,
    activeChartPattern,
    inDemandZone,
    inSupplyZone,
    lastSwingHigh: lastSH ? lastSH.price : null,
    lastSwingLow: lastSL ? lastSL.price : null,
  };
}
