import { getMarketCandlesStrict } from '../src/engine/dataFetcher';
import { AlphaFeatureFlags, evaluateMarketData } from '../src/engine/indicators';
import {
  assertNoFuture,
  computeForwardOutcome,
  getCandleCloseMs,
  sliceCandlesAsOf,
} from '../src/engine/timeTravel';
import { OHLCV } from '../src/types/market';

const TICKERS = ['AAPL', 'MSFT', 'NVDA', 'AMD', 'META', 'JPM', 'XOM', 'LLY', 'AVGO', 'TSLA'];
const HOLD_DAYS = 14;
const STEP_BARS = 10;
const MIN_HISTORY_BARS = 260;

interface VariantConfig {
  name: string;
  flags: AlphaFeatureFlags;
}

const VARIANTS: VariantConfig[] = [
  {
    name: 'Baseline (All Off)',
    flags: {
      enableRelativeStrength: false,
      enableMarketRegimeGate: false,
      enable52wAndMomentum12_1: false,
    },
  },
  {
    name: '+ Relative Strength',
    flags: {
      enableRelativeStrength: true,
      enableMarketRegimeGate: false,
      enable52wAndMomentum12_1: false,
    },
  },
  {
    name: '+ Market Regime Gate',
    flags: {
      enableRelativeStrength: false,
      enableMarketRegimeGate: true,
      enable52wAndMomentum12_1: false,
    },
  },
  {
    name: '+ 52w High & 12-1 Mom',
    flags: {
      enableRelativeStrength: false,
      enableMarketRegimeGate: false,
      enable52wAndMomentum12_1: true,
    },
  },
  {
    name: 'All Combined',
    flags: {
      enableRelativeStrength: true,
      enableMarketRegimeGate: true,
      enable52wAndMomentum12_1: true,
    },
  },
];

interface VariantStats {
  name: string;
  evaluations: number;
  directionalSignals: number;
  strongSignals: number;
  hits: number;
  sumSignedReturnPct: number;
  sumRawReturnPct: number;
  longSignals: number;
  longHits: number;
  sumLongReturnPct: number;
  shortSignals: number;
  shortHits: number;
  sumShortSignedReturnPct: number;
  projectedMoveCount: number;
  sumProjectedSignedPct: number;
  sumActualSignedPct: number;
  sumProjectedAbsErrorPct: number;
}

function buildSyntheticMarketDataset(): {
  spy: OHLCV[];
  vix: OHLCV[];
  stocks: Record<string, OHLCV[]>;
} {
  const N = 420;
  const startMs = Date.UTC(2024, 0, 2, 14, 30, 0);
  const spy: OHLCV[] = [];
  const vix: OHLCV[] = [];
  let spyPx = 470;
  let seed = 42;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647 - 0.5;
  };

  for (let i = 0; i < N; i++) {
    // Bull phase -> mid-sample risk-off correction -> recovery bull phase
    const regimeDrift = i < 190 ? 0.0009 : i < 290 ? -0.0014 : 0.0012;
    const prev = spyPx;
    spyPx = prev * (1 + regimeDrift + rnd() * 0.012);
    const time = startMs + i * 86_400_000;
    spy.push({
      time,
      open: prev,
      high: Math.max(prev, spyPx) * 1.006,
      low: Math.min(prev, spyPx) * 0.994,
      close: spyPx,
      volume: 70_000_000,
    });
    const baseVix = i >= 190 && i < 290 ? 25 + Math.sin(i / 6) * 4 : 15 + Math.sin(i / 8) * 1.8;
    vix.push({
      time,
      open: baseVix,
      high: baseVix + 1.1,
      low: baseVix - 0.9,
      close: baseVix + rnd() * 1.5,
      volume: 0,
    });
  }

  const stocks: Record<string, OHLCV[]> = {};
  TICKERS.forEach((sym, idx) => {
    const beta = 0.8 + (idx % 5) * 0.25;
    const alphaDrift = (idx - 4) * 0.00025;
    let px = 80 + idx * 25;
    const series: OHLCV[] = [];
    for (let i = 0; i < N; i++) {
      const spyRet = i > 0 ? spy[i].close / spy[i - 1].close - 1 : 0;
      const prev = px;
      const noise = rnd() * 0.022;
      px = Math.max(10, prev * (1 + beta * spyRet + alphaDrift + noise));
      series.push({
        time: spy[i].time,
        open: prev,
        high: Math.max(prev, px) * 1.012,
        low: Math.min(prev, px) * 0.988,
        close: px,
        volume: 12_000_000 + Math.round(Math.abs(noise) * 300_000_000),
      });
    }
    stocks[sym] = series;
  });

  return { spy, vix, stocks };
}

async function loadDataset(): Promise<{
  source: 'live-yahoo' | 'synthetic-fallback';
  spy: OHLCV[] | null;
  vix: OHLCV[] | null;
  stocks: Record<string, OHLCV[]>;
}> {
  const [spy, vix] = await Promise.all([
    getMarketCandlesStrict('SPY', 'stocks', '1d', 300, undefined, 7000),
    getMarketCandlesStrict('^VIX', 'stocks', '1d', 120, undefined, 7000),
  ]);

  const stocks: Record<string, OHLCV[]> = {};
  await Promise.all(
    TICKERS.map(async (sym) => {
      const c = await getMarketCandlesStrict(sym, 'stocks', '1d', 300, undefined, 7000);
      if (c && c.length >= MIN_HISTORY_BARS + 20) {
        stocks[sym] = c;
      }
    })
  );

  if (spy && spy.length >= 280 && Object.keys(stocks).length >= 3) {
    return { source: 'live-yahoo', spy, vix, stocks };
  }

  const synth = buildSyntheticMarketDataset();
  return { source: 'synthetic-fallback', spy: synth.spy, vix: synth.vix, stocks: synth.stocks };
}

async function main() {
  console.log('Loading daily historical candles for forward evaluation...');
  const dataset = await loadDataset();
  const loadedTickers = Object.keys(dataset.stocks);
  console.log(
    `Dataset source: ${dataset.source} | Tickers (${loadedTickers.length}): ${loadedTickers.join(', ')} | SPY bars: ${dataset.spy?.length ?? 0} | VIX bars: ${dataset.vix?.length ?? 0}`
  );

  const statsMap = new Map<string, VariantStats>();
  for (const v of VARIANTS) {
    statsMap.set(v.name, {
      name: v.name,
      evaluations: 0,
      directionalSignals: 0,
      strongSignals: 0,
      hits: 0,
      sumSignedReturnPct: 0,
      sumRawReturnPct: 0,
      longSignals: 0,
      longHits: 0,
      sumLongReturnPct: 0,
      shortSignals: 0,
      shortHits: 0,
      sumShortSignedReturnPct: 0,
      projectedMoveCount: 0,
      sumProjectedSignedPct: 0,
      sumActualSignedPct: 0,
      sumProjectedAbsErrorPct: 0,
    });
  }

  for (const sym of loadedTickers) {
    const fullStock = dataset.stocks[sym];
    const maxEvalIdx = fullStock.length - 16;
    if (maxEvalIdx < MIN_HISTORY_BARS) continue;
    process.stdout.write(`Evaluating ${sym} (${fullStock.length} bars)...\n`);

    for (let idx = MIN_HISTORY_BARS; idx <= maxEvalIdx; idx += STEP_BARS) {
      const barTime = fullStock[idx].time;
      const asOfMs = getCandleCloseMs(barTime < 1e12 ? barTime * 1000 : barTime, '1d', 'stocks');

      const slicedStock = sliceCandlesAsOf(fullStock, asOfMs, '1d', 'stocks');
      assertNoFuture(slicedStock, asOfMs);
      if (slicedStock.length < MIN_HISTORY_BARS) continue;

      const slicedSpy = dataset.spy ? sliceCandlesAsOf(dataset.spy, asOfMs, '1d', 'stocks') : null;
      const slicedVix = dataset.vix ? sliceCandlesAsOf(dataset.vix, asOfMs, '1d', 'stocks') : null;
      if (slicedSpy) assertNoFuture(slicedSpy, asOfMs);
      if (slicedVix) assertNoFuture(slicedVix, asOfMs);

      for (const variant of VARIANTS) {
        const st = statsMap.get(variant.name)!;
        const ev = evaluateMarketData(
          slicedStock,
          sym,
          'stocks',
          '1d',
          'live',
          'swing',
          undefined,
          asOfMs,
          {
            benchmarkContext: {
              spyCandles: slicedSpy,
              vixCandles: slicedVix,
            },
            featureFlags: variant.flags,
          }
        );
        if (!ev) continue;
        st.evaluations++;

        const outcome = computeForwardOutcome(
          fullStock,
          asOfMs,
          ev.price,
          HOLD_DAYS,
          ev.signal,
          '1d',
          'stocks'
        );
        if (!outcome || outcome.directionalHit === null) continue;

        st.directionalSignals++;
        if (ev.signal === 'STRONG BUY' || ev.signal === 'STRONG SELL') {
          st.strongSignals++;
        }
        if (outcome.directionalHit) {
          st.hits++;
        }
        const signedRet =
          outcome.signalDirection === 'SELL' ? -outcome.returnPct : outcome.returnPct;
        const projectedMagnitude = Math.max(0, ev.probabilities?.expectedMovePct ?? 0);
        const projectedSigned = outcome.signalDirection === 'SELL' ? -projectedMagnitude : projectedMagnitude;
        st.projectedMoveCount++;
        st.sumProjectedSignedPct += projectedSigned;
        st.sumActualSignedPct += signedRet;
        st.sumProjectedAbsErrorPct += Math.abs(projectedSigned - signedRet);
        st.sumSignedReturnPct += signedRet;
        st.sumRawReturnPct += outcome.returnPct;

        if (outcome.signalDirection === 'BUY') {
          st.longSignals++;
          if (outcome.directionalHit) st.longHits++;
          st.sumLongReturnPct += outcome.returnPct;
        } else if (outcome.signalDirection === 'SELL') {
          st.shortSignals++;
          if (outcome.directionalHit) st.shortHits++;
          st.sumShortSignedReturnPct += signedRet;
        }
      }
    }
  }

  console.log('\n=== Forward Walk-Forward Evaluation (14-Day Horizon) ===');
  const rows = VARIANTS.map((v) => {
    const s = statsMap.get(v.name)!;
    const hitRate = s.directionalSignals > 0 ? (s.hits / s.directionalSignals) * 100 : 0;
    const avgSignedRet = s.directionalSignals > 0 ? s.sumSignedReturnPct / s.directionalSignals : 0;
    const avgRawRet = s.directionalSignals > 0 ? s.sumRawReturnPct / s.directionalSignals : 0;
    const longHit = s.longSignals > 0 ? (s.longHits / s.longSignals) * 100 : 0;
    const shortHit = s.shortSignals > 0 ? (s.shortHits / s.shortSignals) * 100 : 0;
    return {
      Variant: s.name,
      Signals: s.directionalSignals,
      Strong: s.strongSignals,
      'Hit Rate %': Number(hitRate.toFixed(2)),
      'Avg Dir Ret %': Number(avgSignedRet.toFixed(3)),
      'Avg Raw Ret %': Number(avgRawRet.toFixed(3)),
      'Avg Projected %': Number((s.projectedMoveCount ? s.sumProjectedSignedPct / s.projectedMoveCount : 0).toFixed(3)),
      'Avg Actual Dir %': Number((s.projectedMoveCount ? s.sumActualSignedPct / s.projectedMoveCount : 0).toFixed(3)),
      'Projection MAE %': Number((s.projectedMoveCount ? s.sumProjectedAbsErrorPct / s.projectedMoveCount : 0).toFixed(3)),
      'Long (n / Hit%)': `${s.longSignals} / ${longHit.toFixed(1)}%`,
      'Short (n / Hit%)': `${s.shortSignals} / ${shortHit.toFixed(1)}%`,
    };
  });
  console.table(rows);
  process.exit(0);
}

main().catch((err) => {
  console.error('forwardEval failed:', err);
  process.exit(1);
});
