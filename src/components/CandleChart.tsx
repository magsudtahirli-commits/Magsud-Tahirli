import React, { useRef, useEffect, useState, useMemo } from 'react';
import { IndicatorRow, FibLevels, VolumeProfileResult } from '../types/market';
import { formatPrice } from '../engine/indicators';

interface CandleChartProps {
  data: IndicatorRow[];
  fib?: FibLevels | null;
  vp?: VolumeProfileResult | null;
  entryZone?: { low: number; high: number } | null;
  height?: number;
}

export const CandleChart: React.FC<CandleChartProps> = ({
  data,
  fib,
  vp,
  entryZone,
  height = 420,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [canvasWidth, setCanvasWidth] = useState<number>(0);
  const [showIndicators, setShowIndicators] = useState({
    ema: true,
    vwap: true,
    supertrend: true,
    bb: false,
    donchian: true,
    fib: true,
    vp: true,
    levels: true,
  });

  // Calculate visible range (default last 90 bars)
  const visibleCount = Math.min(data.length, 90);
  const visibleData = useMemo(() => {
    return data.slice(-visibleCount);
  }, [data, visibleCount]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const updateWidth = () => {
      const w = Math.floor(canvas.getBoundingClientRect().width);
      if (w > 0) setCanvasWidth((prev) => (prev !== w ? w : prev));
    };
    updateWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateWidth);
      ro.observe(canvas);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || visibleData.length === 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : canvasWidth;
    if (width <= 10) return;

    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);
    const paddingRight = 65;
    const paddingBottom = 26;
    const paddingTop = 15;
    const chartWidth = width - paddingRight;
    const chartHeight = height - paddingBottom - paddingTop;
    const mainHeight = chartHeight * 0.78;
    const volumeHeight = chartHeight * 0.22;
    const volumeTop = paddingTop + mainHeight;

    // Clear background (TradingView dark canvas)
    ctx.fillStyle = '#131722';
    ctx.fillRect(0, 0, width, height);

    // Compute min / max prices in visible window
    let minPrice = Infinity;
    let maxPrice = -Infinity;
    let maxVol = 0;

    for (const d of visibleData) {
      if (d.low < minPrice) minPrice = d.low;
      if (d.high > maxPrice) maxPrice = d.high;
      if (d.volume > maxVol) maxVol = d.volume;

      if (showIndicators.ema) {
        if (d.ema9 && d.ema9 < minPrice) minPrice = d.ema9;
        if (d.ema9 && d.ema9 > maxPrice) maxPrice = d.ema9;
        if (d.ema19 && d.ema19 < minPrice) minPrice = d.ema19;
        if (d.ema19 && d.ema19 > maxPrice) maxPrice = d.ema19;
        if (d.emaFast && d.emaFast < minPrice) minPrice = d.emaFast;
        if (d.emaFast && d.emaFast > maxPrice) maxPrice = d.emaFast;
        if (d.emaSlow && d.emaSlow < minPrice) minPrice = d.emaSlow;
        if (d.emaSlow && d.emaSlow > maxPrice) maxPrice = d.emaSlow;
      }
      if (showIndicators.vwap) {
        if (d.vwap && d.vwap < minPrice) minPrice = d.vwap;
        if (d.vwap && d.vwap > maxPrice) maxPrice = d.vwap;
        if (d.buyerVwap && d.buyerVwap < minPrice) minPrice = d.buyerVwap;
        if (d.buyerVwap && d.buyerVwap > maxPrice) maxPrice = d.buyerVwap;
        if (d.sellerVwap && d.sellerVwap < minPrice) minPrice = d.sellerVwap;
        if (d.sellerVwap && d.sellerVwap > maxPrice) maxPrice = d.sellerVwap;
      }
      if (showIndicators.supertrend && d.supertrend) {
        if (d.supertrend < minPrice) minPrice = d.supertrend;
        if (d.supertrend > maxPrice) maxPrice = d.supertrend;
      }
      if (showIndicators.donchian && d.donU && d.donL) {
        if (d.donL < minPrice) minPrice = d.donL;
        if (d.donU > maxPrice) maxPrice = d.donU;
      }
      if (showIndicators.bb && d.bbUpper && d.bbLower) {
        if (d.bbLower < minPrice) minPrice = d.bbLower;
        if (d.bbUpper > maxPrice) maxPrice = d.bbUpper;
      }
    }

    if (minPrice === Infinity || maxPrice === -Infinity) return;
    const priceRange = maxPrice - minPrice || 1;
    const priceMargin = priceRange * 0.05;
    const chartMin = minPrice - priceMargin;
    const chartMax = maxPrice + priceMargin;
    const actualRange = chartMax - chartMin;

    const priceToY = (p: number) => {
      return paddingTop + mainHeight - ((p - chartMin) / actualRange) * mainHeight;
    };

    const barWidth = chartWidth / visibleData.length;
    const candleWidth = Math.max(2, barWidth * 0.7);

    // Grid lines
    ctx.strokeStyle = '#1E222D';
    ctx.lineWidth = 1;
    const gridSteps = 5;
    ctx.fillStyle = '#64748b';
    ctx.font = '10px monospace';
    ctx.textAlign = 'left';

    for (let i = 0; i <= gridSteps; i++) {
      const p = chartMin + (i / gridSteps) * actualRange;
      const y = priceToY(p);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(chartWidth, y);
      ctx.stroke();

      ctx.fillText(formatPrice(p), chartWidth + 6, y + 3);
    }

    // Volume Profile rendering
    if (showIndicators.vp && vp && vp.profile && vp.profile.length > 0) {
      const maxVpVol = Math.max(...vp.profile.map((b) => b.volume), 1);
      const vpMaxWidth = chartWidth * 0.22;

      for (let i = 0; i < vp.profile.length; i++) {
        const bin = vp.profile[i];
        const nextPrice = i < vp.profile.length - 1 ? vp.profile[i + 1].price : bin.price;
        const binHeight = Math.abs(priceToY(bin.price) - priceToY(nextPrice)) || 6;
        const binW = (bin.volume / maxVpVol) * vpMaxWidth;
        const y = priceToY(bin.price) - binHeight / 2;

        const isPoc = Math.abs(bin.price - vp.POC) / vp.POC < 0.004;
        const inVa = bin.price >= vp.VAL && bin.price <= vp.VAH;

        ctx.fillStyle = isPoc
          ? 'rgba(245, 158, 11, 0.45)'
          : inVa
          ? 'rgba(6, 182, 212, 0.25)'
          : 'rgba(51, 65, 85, 0.18)';
        ctx.fillRect(0, y, binW, Math.max(2, binHeight - 1));
      }

      // Shaded POC Reversal Zone band + dashed POC line
      const lastAtrVal = visibleData[visibleData.length - 1]?.atr ?? vp.POC * 0.01;
      const pocHalfBand = Math.max(0.45 * lastAtrVal, vp.POC * 0.004);
      const pocZoneTop = priceToY(vp.POC + pocHalfBand);
      const pocZoneBot = priceToY(vp.POC - pocHalfBand);
      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.fillRect(0, Math.min(pocZoneTop, pocZoneBot), chartWidth, Math.max(4, Math.abs(pocZoneBot - pocZoneTop)));

      const pocY = priceToY(vp.POC);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, pocY);
      ctx.lineTo(chartWidth, pocY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#f59e0b';
      ctx.fillText(`POC Reversal Zone (${formatPrice(vp.POC)})`, 4, pocY - 4);

      // Draw VAH / VAL
      const vahY = priceToY(vp.VAH);
      const valY = priceToY(vp.VAL);
      ctx.strokeStyle = 'rgba(6, 182, 212, 0.5)';
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(0, vahY);
      ctx.lineTo(chartWidth, vahY);
      ctx.moveTo(0, valY);
      ctx.lineTo(chartWidth, valY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Fibonacci Retracement Levels
    if (showIndicators.fib && fib && fib.levels) {
      const fibColors: Record<string, string> = {
        '0.0': 'rgba(148, 163, 184, 0.45)',
        '23.6': 'rgba(168, 85, 247, 0.4)',
        '38.2': 'rgba(192, 132, 252, 0.85)',
        '50.0': 'rgba(250, 204, 21, 0.85)',
        '61.8': 'rgba(192, 132, 252, 0.85)',
        '78.6': 'rgba(168, 85, 247, 0.4)',
        '100.0': 'rgba(148, 163, 184, 0.45)',
      };

      const labelX = showIndicators.vp ? Math.round(chartWidth * 0.24) : 8;
      let lastLabelY = -999;

      for (const [ratio, lvl] of Object.entries(fib.levels)) {
        if (lvl < chartMin || lvl > chartMax) continue;
        const fy = priceToY(lvl);
        ctx.strokeStyle = fibColors[ratio] || 'rgba(168, 85, 247, 0.5)';
        ctx.lineWidth = ratio === '38.2' || ratio === '61.8' ? 1.5 : 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(0, fy);
        ctx.lineTo(chartWidth, fy);
        ctx.stroke();
        ctx.setLineDash([]);

        // Skip crowded intermediate labels if too close vertically
        const isPrimary = ratio === '0.0' || ratio === '38.2' || ratio === '50.0' || ratio === '61.8' || ratio === '100.0';
        if (isPrimary && Math.abs(fy - lastLabelY) >= 18) {
          const text = `Fib ${ratio}% · ${formatPrice(lvl)}`;
          const tw = ctx.measureText(text).width;
          ctx.fillStyle = 'rgba(13, 16, 23, 0.82)';
          ctx.fillRect(labelX - 2, fy - 12, tw + 4, 11);
          ctx.fillStyle = fibColors[ratio] || '#c084fc';
          ctx.fillText(text, labelX, fy - 3);
          lastLabelY = fy;
        }
      }
    }

    // Donchian Channels (20)
    if (showIndicators.donchian) {
      ctx.strokeStyle = 'rgba(14, 165, 233, 0.4)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < visibleData.length; i++) {
        const u = visibleData[i].donU;
        if (u !== undefined) {
          const x = i * barWidth + barWidth / 2;
          const y = priceToY(u);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
      }
      ctx.stroke();

      ctx.beginPath();
      started = false;
      for (let i = 0; i < visibleData.length; i++) {
        const l = visibleData[i].donL;
        if (l !== undefined) {
          const x = i * barWidth + barWidth / 2;
          const y = priceToY(l);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
      }
      ctx.stroke();

      // Donchian Midline
      ctx.strokeStyle = 'rgba(14, 165, 233, 0.7)';
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      started = false;
      for (let i = 0; i < visibleData.length; i++) {
        const m = visibleData[i].donM;
        if (m !== undefined) {
          const x = i * barWidth + barWidth / 2;
          const y = priceToY(m);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // EMA lines (EMA 9 violet, EMA 19 cyan-teal, EMA 21 sky, EMA 200 amber)
    if (showIndicators.ema) {
      const drawEmaLine = (
        key: 'ema9' | 'ema19' | 'emaFast' | 'emaSlow',
        color: string,
        lineWidth = 1.5
      ) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < visibleData.length; i++) {
          const val = visibleData[i][key];
          if (val !== undefined) {
            const x = i * barWidth + barWidth / 2;
            const y = priceToY(val);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
        }
        ctx.stroke();
      };

      drawEmaLine('ema9', 'rgba(167, 139, 250, 0.78)', 1.1); // EMA 9
      drawEmaLine('ema19', 'rgba(34, 211, 238, 0.68)', 1.1); // EMA 19
      drawEmaLine('emaFast', '#38bdf8', 1.5); // EMA 21
      drawEmaLine('emaSlow', '#f59e0b', 1.7); // EMA 200
    }

    // VWAP + Buyer/Seller VWAP overlays
    if (showIndicators.vwap) {
      const drawVwapSeries = (
        key: 'vwap' | 'buyerVwap' | 'sellerVwap',
        color: string,
        dashed: number[] = [],
        lineWidth = 1.4
      ) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.setLineDash(dashed);
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < visibleData.length; i++) {
          const val = visibleData[i][key];
          if (val !== undefined) {
            const x = i * barWidth + barWidth / 2;
            const y = priceToY(val);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
        }
        ctx.stroke();
        ctx.setLineDash([]);
      };

      drawVwapSeries('buyerVwap', 'rgba(16, 185, 129, 0.5)', [3, 3], 1);
      drawVwapSeries('sellerVwap', 'rgba(244, 63, 94, 0.5)', [3, 3], 1);
      drawVwapSeries('vwap', '#eab308', [], 1.5);
    }

    // Supertrend Dynamic Trailing Line
    if (showIndicators.supertrend) {
      ctx.lineWidth = 1.6;
      for (let i = 1; i < visibleData.length; i++) {
        const prev = visibleData[i - 1];
        const curr = visibleData[i];
        if (prev.supertrend === undefined || curr.supertrend === undefined) continue;
        ctx.strokeStyle = curr.supertrendBull ? 'rgba(16, 185, 129, 0.85)' : 'rgba(244, 63, 94, 0.85)';
        ctx.beginPath();
        ctx.moveTo((i - 1) * barWidth + barWidth / 2, priceToY(prev.supertrend));
        ctx.lineTo(i * barWidth + barWidth / 2, priceToY(curr.supertrend));
        ctx.stroke();
      }
    }

    // Bollinger Bands (20, 2.0)
    if (showIndicators.bb) {
      const drawBbLine = (key: 'bbUpper' | 'bbLower', color: string) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < visibleData.length; i++) {
          const val = visibleData[i][key];
          if (val !== undefined) {
            const x = i * barWidth + barWidth / 2;
            const y = priceToY(val);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
        }
        ctx.stroke();
        ctx.setLineDash([]);
      };
      drawBbLine('bbUpper', 'rgba(192, 132, 252, 0.55)');
      drawBbLine('bbLower', 'rgba(192, 132, 252, 0.55)');
    }

    // Structural Entry Zone band
    if (showIndicators.levels && entryZone) {
      const yTop = priceToY(entryZone.high);
      const yBot = priceToY(entryZone.low);
      ctx.fillStyle = 'rgba(6, 182, 212, 0.08)';
      ctx.fillRect(0, Math.min(yTop, yBot), chartWidth, Math.max(2, Math.abs(yBot - yTop)));
    }

    // Volume bars
    const volScale = maxVol > 0 ? (volumeHeight - 8) / maxVol : 0;
    for (let i = 0; i < visibleData.length; i++) {
      const d = visibleData[i];
      const isUp = d.close >= d.open;
      const x = i * barWidth + (barWidth - candleWidth) / 2;
      const vH = d.volume * volScale;
      const y = volumeTop + volumeHeight - vH;

      ctx.fillStyle = isUp ? 'rgba(8, 153, 129, 0.38)' : 'rgba(242, 54, 69, 0.38)';
      ctx.fillRect(x, y, candleWidth, vH);
    }

    // Candlesticks (TradingView teal / coral)
    for (let i = 0; i < visibleData.length; i++) {
      const d = visibleData[i];
      const isUp = d.close >= d.open;
      const x = i * barWidth + (barWidth - candleWidth) / 2;
      const centerX = x + candleWidth / 2;

      const yHigh = priceToY(d.high);
      const yLow = priceToY(d.low);
      const yOpen = priceToY(d.open);
      const yClose = priceToY(d.close);

      const color = isUp ? '#089981' : '#F23645';
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;

      // Wick
      ctx.beginPath();
      ctx.moveTo(centerX, yHigh);
      ctx.lineTo(centerX, yLow);
      ctx.stroke();

      // Body
      const bodyTop = Math.min(yOpen, yClose);
      const bodyHeight = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(x, bodyTop, candleWidth, bodyHeight);
    }

    // Separator between chart and volume
    ctx.strokeStyle = '#2A2E39';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, volumeTop);
    ctx.lineTo(chartWidth, volumeTop);
    ctx.stroke();

    // Hover Crosshair
    if (hoverIndex !== null && hoverIndex >= 0 && hoverIndex < visibleData.length) {
      const hx = hoverIndex * barWidth + barWidth / 2;
      const hData = visibleData[hoverIndex];
      const hy = priceToY(hData.close);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);

      ctx.beginPath();
      ctx.moveTo(hx, paddingTop);
      ctx.lineTo(hx, height - paddingBottom);
      ctx.moveTo(0, hy);
      ctx.lineTo(chartWidth, hy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Label on axis
      ctx.fillStyle = '#2962FF';
      ctx.fillRect(chartWidth, hy - 10, paddingRight, 20);
      ctx.strokeStyle = '#2962FF';
      ctx.strokeRect(chartWidth, hy - 10, paddingRight, 20);
      ctx.fillStyle = '#F0F3FA';
      ctx.fillText(formatPrice(hData.close), chartWidth + 5, hy + 4);
    }
  }, [visibleData, height, canvasWidth, showIndicators, fib, vp, entryZone, hoverIndex]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || visibleData.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const paddingRight = 65;
    const chartWidth = rect.width - paddingRight;
    if (x < 0 || x > chartWidth) {
      setHoverIndex(null);
      return;
    }
    const barWidth = chartWidth / visibleData.length;
    const idx = Math.floor(x / barWidth);
    setHoverIndex(Math.max(0, Math.min(visibleData.length - 1, idx)));
  };

  const handleMouseLeave = () => {
    setHoverIndex(null);
  };

  const activeBar = hoverIndex !== null ? visibleData[hoverIndex] : visibleData[visibleData.length - 1];

  return (
    <div className="w-full max-w-full min-w-0 flex flex-col bg-[#131722] border border-[#2A2E39] rounded-lg overflow-hidden">
      {/* Chart Legend & Toggles */}
      <div className="px-3 py-2 bg-[#1E222D] border-b border-[#2A2E39] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono min-w-0">
        {/* Active Bar OHLCV readout */}
        {activeBar && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-300 max-w-full text-[10px]">
            <span>
              O: <strong className="text-white">{formatPrice(activeBar.open)}</strong>
            </span>
            <span>
              H: <strong className="text-white">{formatPrice(activeBar.high)}</strong>
            </span>
            <span>
              L: <strong className="text-white">{formatPrice(activeBar.low)}</strong>
            </span>
            <span>
              C: <strong className="text-white">{formatPrice(activeBar.close)}</strong>
            </span>
            {activeBar.volume > 0 && (
              <span>
                Vol: <strong className="text-white">{activeBar.volume.toLocaleString()}</strong>
              </span>
            )}
            {activeBar.rsi !== undefined && (
              <span>
                RSI: <strong className={activeBar.rsi > 70 ? 'text-rose-400' : activeBar.rsi < 30 ? 'text-emerald-400' : 'text-slate-300'}>{activeBar.rsi.toFixed(1)}</strong>
              </span>
            )}
            {activeBar.vwap !== undefined && (
              <span>
                VWAP: <strong className={activeBar.close >= activeBar.vwap ? 'text-emerald-400' : 'text-rose-400'}>{formatPrice(activeBar.vwap)}</strong>
              </span>
            )}
            {activeBar.buyVolPct !== undefined && (
              <span>
                BuyVol: <strong className={activeBar.buyVolPct >= 52 ? 'text-emerald-400' : activeBar.buyVolPct <= 48 ? 'text-rose-400' : 'text-slate-300'}>{activeBar.buyVolPct.toFixed(0)}%</strong>
              </span>
            )}
          </div>
        )}

        {/* Indicator Toggles */}
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setShowIndicators((p) => ({ ...p, ema: !p.ema }))}
            className={`px-1.5 py-0.5 rounded text-[9.5px] transition-colors cursor-pointer ${
              showIndicators.ema
                ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                : 'text-slate-500 hover:text-slate-400'
            }`}
          >
            EMA (9/19/21/200)
          </button>
          <button
            type="button"
            onClick={() => setShowIndicators((p) => ({ ...p, vwap: !p.vwap }))}
            className={`px-1.5 py-0.5 rounded text-[9.5px] transition-colors cursor-pointer ${
              showIndicators.vwap
                ? 'bg-yellow-500/20 text-yellow-300 border border-yellow-500/40'
                : 'text-slate-500 hover:text-slate-400'
            }`}
          >
            VWAP / B-S
          </button>
          <button
            type="button"
            onClick={() => setShowIndicators((p) => ({ ...p, supertrend: !p.supertrend }))}
            className={`px-1.5 py-0.5 rounded text-[9.5px] transition-colors cursor-pointer ${
              showIndicators.supertrend
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                : 'text-slate-500 hover:text-slate-400'
            }`}
          >
            Supertrend
          </button>
          <button
            type="button"
            onClick={() => setShowIndicators((p) => ({ ...p, bb: !p.bb }))}
            className={`px-1.5 py-0.5 rounded text-[9.5px] transition-colors cursor-pointer ${
              showIndicators.bb
                ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40'
                : 'text-slate-500 hover:text-slate-400'
            }`}
          >
            BB (20,2)
          </button>
          <button
            type="button"
            onClick={() => setShowIndicators((p) => ({ ...p, donchian: !p.donchian }))}
            className={`px-1.5 py-0.5 rounded text-[9.5px] transition-colors cursor-pointer ${
              showIndicators.donchian
                ? 'bg-blue-500/20 text-blue-300 border border-blue-500/40'
                : 'text-slate-500 hover:text-slate-400'
            }`}
          >
            Donchian (20)
          </button>
          <button
            type="button"
            onClick={() => setShowIndicators((p) => ({ ...p, fib: !p.fib }))}
            className={`px-1.5 py-0.5 rounded text-[9.5px] transition-colors cursor-pointer ${
              showIndicators.fib
                ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40'
                : 'text-slate-500 hover:text-slate-400'
            }`}
          >
            Fibonacci
          </button>
          <button
            type="button"
            onClick={() => setShowIndicators((p) => ({ ...p, vp: !p.vp }))}
            className={`px-1.5 py-0.5 rounded text-[9.5px] transition-colors cursor-pointer ${
              showIndicators.vp
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                : 'text-slate-500 hover:text-slate-400'
            }`}
          >
            Volume Profile
          </button>
          <button
            type="button"
            onClick={() => setShowIndicators((p) => ({ ...p, levels: !p.levels }))}
            className={`px-1.5 py-0.5 rounded text-[9.5px] transition-colors cursor-pointer ${
              showIndicators.levels
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                : 'text-slate-500 hover:text-slate-400'
            }`}
          >
            Entry Zone
          </button>
        </div>
      </div>

      {/* Canvas container */}
      <div className="relative w-full" style={{ height }}>
        <canvas
          ref={canvasRef}
          onMouseMove={handleMouseMove}
          onMouseLeave={handleMouseLeave}
          className="w-full h-full block cursor-crosshair"
        />
      </div>
    </div>
  );
};
