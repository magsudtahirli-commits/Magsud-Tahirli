import test from 'node:test';
import assert from 'node:assert/strict';
import { combineTechnicalAndNewsSignal, isDirectTickerNewsItem } from './newsSignalEngine';
import { EvaluationResult } from '../types/market';
import { PreMarketNewsItem } from '../types/premarketNews';

function createMockEvaluation(overrides: Partial<EvaluationResult> = {}): EvaluationResult {
  const baseProbabilities = {
    buyProbability: 42,
    sellProbability: 24,
    noTradeProbability: 34,
    predictedDirection: 'BUY' as const,
    expectedMovePct: 6.4,
    projectedPricePct: 6.4,
    potentialMaxMovePct: 9.2,
    signalStrength: 58,
    buyScore: 62,
    sellScore: 28,
    noTradeScore: 34,
    supportingEvidence: ['Uptrend intact'],
    conflictingEvidence: ['Mild resistance overhead'],
  };

  return {
    symbol: 'CRWV',
    name: 'CoreWeave, Inc.',
    market: 'stocks',
    timeframe: '1d',
    tradeStyle: 'swing',
    dataSource: 'live',
    price: 92,
    signal: 'NEUTRAL / WAIT',
    score: 0,
    rawScore: 0,
    confidence: 52,
    grade: 'C',
    setupType: 'BREAKOUT',
    regime: 'STRONG TREND',
    detailedRegime: 'STRONG BULLISH TREND',
    regimeAnalysis: {
      coarseRegime: 'STRONG TREND',
      detailedRegime: 'STRONG BULLISH TREND',
      volatilityRatio: 1.12,
      histVolatilityPct: 48,
      bbBandwidthPct: 4.5,
      ttmSqueeze: false,
      efficiencyRatio: 0.62,
      volatilityRating: 6,
      volatilityLabel: 'Elevated',
      weights: {
        trend: 1.2,
        momentum: 1.1,
        volume: 1.1,
        structure: 1.0,
        mtf: 1.0,
        meanReversion: 0.7,
        noTradeBias: 0.9,
      },
      rationale: 'Constructive momentum.',
    },
    volatilityRating: 6,
    volatilityLabel: 'Elevated',
    adx: 26,
    htfBias: 'BULLISH',
    htfAligned: true,
    rsi: 54,
    atr: 3.8,
    relVol: 1.4,
    vwap: 90.5,
    buyerVwap: 91.0,
    sellerVwap: 92.5,
    buyVolPct: 58,
    emaMid: 89.2,
    bbSqueeze: false,
    divergence: 'none',
    inFib: true,
    inVa: true,
    fib: {
      high: 100,
      low: 80,
      upswing: true,
      levels: { '0.382': 92.36, '0.5': 90, '0.618': 87.64 },
    },
    vp: { POC: 90, VAH: 95, VAL: 86 },
    entryZone: null,
    takeProfit: null,
    takeProfit2: null,
    tpPct: null,
    tp2Pct: null,
    stopLoss: null,
    slPct: null,
    riskReward: null,
    estHigh: 0,
    entryConfluence: false,
    reasons: ['Price holding above EMA mid'],
    warnings: [],
    deskSummary: {
      verdict: 'Balanced technical posture.',
      executionPlan: 'Wait for confirmation.',
      riskWarning: 'Watch volatility.',
      source: 'quant-engine',
    },
    backtest: {
      strategyReturn: 18.4,
      buyHoldReturn: 12.1,
      tradesCount: 16,
      scoreThreshold: 2,
      winRate: 62.5,
      profitFactor: 1.85,
      maxDrawdown: -7.4,
      avgRR: 1.9,
    },
    candles: [],
    indicators: [],
    probabilities: baseProbabilities,
    ...overrides,
  };
}

function createNewsItem(overrides: Partial<PreMarketNewsItem> = {}): PreMarketNewsItem {
  const now = Date.UTC(2026, 11, 17, 13, 0, 0);
  return {
    id: 'news-1',
    symbol: 'CRWV',
    companyName: 'CoreWeave, Inc.',
    sector: 'Technology',
    title: 'CoreWeave wins multi-billion AI cloud contract and surges on guidance raise',
    summary: 'CRWV expands GPU cluster capacity after strong demand.',
    publisher: 'Reuters',
    sourceFeed: 'Yahoo News',
    link: 'https://finance.yahoo.com/news/coreweave-contract',
    publishedMs: now - 3600_000,
    publishedAtEt: '2026-12-17 07:00:00 ET',
    etTimeOnly: '07:00:00',
    session: 'PRE_MARKET',
    releasedBeforeOpen: true,
    catalystType: 'CONTRACT / PRODUCT',
    sentiment: 'BULLISH',
    catalystScore: 84,
    price: 92,
    preMarketPrice: 97,
    preMarketChangePct: 5.43,
    preMarketVolume: 2_500_000,
    ...overrides,
  };
}

test('preserves pure REGULAR_REGIME when there are no direct news catalysts', () => {
  const baseEval = createMockEvaluation({
    signal: 'BUY / BULLISH BIAS',
    score: 2,
    confidence: 63,
    grade: 'B',
    entryZone: { low: 91.5, high: 92.2 },
    takeProfit: 99,
    takeProfit2: 103,
    tpPct: 7.6,
    tp2Pct: 12.0,
    stopLoss: 87.5,
    slPct: 4.9,
    riskReward: 1.55,
  });

  const unrelatedMacroNews = createNewsItem({
    title: '3 Magnificent High-Yield Dividend Stocks for December',
    summary: 'General dividend commentary across S&P 500 utilities.',
    sourceFeed: 'Yahoo RSS',
    sentiment: 'BULLISH',
  });

  assert.equal(isDirectTickerNewsItem(unrelatedMacroNews, 'CRWV', 'CoreWeave, Inc.'), false);

  const result = combineTechnicalAndNewsSignal(baseEval, [unrelatedMacroNews], {
    nowMs: Date.UTC(2026, 11, 17, 13, 0, 0),
  });

  assert.equal(result.newsSignal?.mode, 'REGULAR_REGIME');
  assert.equal(result.newsSignal?.hasNews, false);
  assert.equal(result.signal, 'BUY / BULLISH BIAS');
  assert.equal(result.score, 2);
  assert.equal(result.confidence, 63);
});

test('combines technicals and direct bullish news catalyst into COMBINED_TECHNICAL_NEWS signal with synthesized levels', () => {
  const nowMs = Date.UTC(2026, 11, 17, 13, 0, 0);
  const neutralTech = createMockEvaluation({
    signal: 'NEUTRAL / WAIT',
    score: 0,
    confidence: 52,
    grade: 'C',
  });

  const result = combineTechnicalAndNewsSignal(
    neutralTech,
    [
      createNewsItem({ id: 'n1', publishedMs: nowMs - 2 * 3600_000 }),
      createNewsItem({
        id: 'n2',
        title: 'CoreWeave price target raised to $120 from $95 at Morgan Stanley',
        catalystType: 'ANALYST RATING',
        sentiment: 'BULLISH',
        publishedMs: nowMs - 4 * 3600_000,
      }),
    ],
    { nowMs }
  );

  assert.equal(result.newsSignal?.mode, 'COMBINED_TECHNICAL_NEWS');
  assert.equal(result.newsSignal?.hasNews, true);
  assert.equal(result.newsSignal?.newsBias, 'BULLISH');
  assert.ok(result.score > 0);
  assert.ok(result.signal === 'BUY / BULLISH BIAS' || result.signal === 'STRONG BUY');
  assert.ok(result.takeProfit !== null && result.takeProfit > result.price);
  assert.ok(result.stopLoss !== null && result.stopLoss > 0 && result.stopLoss < result.price);
  assert.ok(result.riskReward !== null && result.riskReward >= 1.5);
});

test('detects divergence and tempers conviction when technicals and live news conflict', () => {
  const nowMs = Date.UTC(2026, 11, 17, 13, 0, 0);
  const bullTech = createMockEvaluation({
    signal: 'STRONG BUY',
    score: 3,
    confidence: 76,
    grade: 'A',
    entryZone: { low: 91.5, high: 92.2 },
    takeProfit: 102,
    takeProfit2: 108,
    tpPct: 10.9,
    tp2Pct: 17.4,
    stopLoss: 87.5,
    slPct: 4.9,
    riskReward: 2.2,
  });

  const bearishHeadlines = [
    createNewsItem({
      id: 'b1',
      title: 'CRWV shares plunge after cutting full-year guidance and warning on margins',
      catalystType: 'GUIDANCE',
      sentiment: 'BEARISH',
      publishedMs: nowMs - 3600_000,
    }),
    createNewsItem({
      id: 'b2',
      title: 'Analyst downgrades CoreWeave to Sell and cuts price target to $70 from $105',
      catalystType: 'ANALYST RATING',
      sentiment: 'BEARISH',
      publishedMs: nowMs - 2 * 3600_000,
    }),
  ];

  const result = combineTechnicalAndNewsSignal(bullTech, bearishHeadlines, { nowMs });

  assert.equal(result.newsSignal?.mode, 'COMBINED_TECHNICAL_NEWS');
  assert.equal(result.newsSignal?.alignment, 'DIVERGES_FROM_TECHNICAL');
  assert.equal(result.newsSignal?.newsBias, 'BEARISH');
  assert.ok(result.score < 3);
  assert.ok(result.confidence < 76);
  assert.ok(result.warnings.some((w) => w.includes('News Divergence:')));
});

test('never leaks future/live news during historical as-of backtests', () => {
  const nowMs = Date.UTC(2026, 11, 17, 13, 0, 0);
  const baseEval = createMockEvaluation({ signal: 'BUY / BULLISH BIAS', score: 2, confidence: 64 });
  const result = combineTechnicalAndNewsSignal(baseEval, [createNewsItem({ publishedMs: nowMs - 3600_000 })], {
    nowMs,
    asOfMs: Date.UTC(2026, 9, 15, 16, 0, 0),
  });

  assert.equal(result.newsSignal?.mode, 'REGULAR_REGIME');
  assert.equal(result.newsSignal?.hasNews, false);
  assert.equal(result.signal, 'BUY / BULLISH BIAS');
});

test('high-impact breaking news overrides mildly opposing lagging technicals and re-anchors targets', () => {
  const nowMs = Date.UTC(2026, 11, 17, 13, 0, 0);
  const mildBullTech = createMockEvaluation({
    signal: 'BUY / BULLISH BIAS',
    score: 2,
    confidence: 62,
    grade: 'B',
    price: 92,
    entryZone: { low: 91, high: 92.5 },
    takeProfit: 101,
    takeProfit2: 107,
    tpPct: 9.78,
    tp2Pct: 16.3,
    stopLoss: 87,
    slPct: 5.43,
    riskReward: 1.8,
  });

  const breakingBearCatalysts = [
    createNewsItem({
      id: 'brk-1',
      title: 'CRWV slashes guidance, discloses SEC probe and launches secondary offering; shares plunge',
      catalystType: 'GUIDANCE',
      sentiment: 'BEARISH',
      catalystScore: 92,
      preMarketChangePct: -8.4,
      publishedMs: nowMs - 45 * 60_000,
    }),
    createNewsItem({
      id: 'brk-2',
      title: 'CoreWeave downgraded to Underperform after revenue warning and share sale',
      catalystType: 'ANALYST RATING',
      sentiment: 'BEARISH',
      catalystScore: 84,
      preMarketChangePct: -8.4,
      publishedMs: nowMs - 90 * 60_000,
    }),
  ];

  const reacted = combineTechnicalAndNewsSignal(mildBullTech, breakingBearCatalysts, { nowMs });

  assert.equal(reacted.newsSignal?.mode, 'COMBINED_TECHNICAL_NEWS');
  assert.equal(reacted.newsSignal?.alignment, 'NEWS_CATALYST_OVERRIDE');
  assert.equal(reacted.newsSignal?.newsImpactLevel, 'HIGH');
  assert.equal(reacted.newsSignal?.reactionLabel, 'Breaking News Override');
  assert.ok(reacted.score < 0, `Expected bearish flipped score, got ${reacted.score}`);
  assert.ok(
    reacted.signal === 'SELL / BEARISH BIAS' || reacted.signal === 'STRONG SELL',
    `Expected bearish signal, got ${reacted.signal}`
  );
  // Ensure directional targets re-anchored cleanly for short side
  assert.ok(reacted.takeProfit !== null && reacted.takeProfit < reacted.price);
  assert.ok(reacted.stopLoss !== null && reacted.stopLoss > reacted.price);
  assert.ok(reacted.probabilities);
  assert.equal(
    Math.abs(Math.abs(reacted.probabilities!.projectedPricePct!) - reacted.probabilities!.expectedMovePct!) < 0.02,
    true
  );
});

test('confirms technical breakout with live price reaction and expands expected move while preserving sign parity', () => {
  const nowMs = Date.UTC(2026, 11, 17, 13, 0, 0);
  const bullTech = createMockEvaluation({
    signal: 'BUY / BULLISH BIAS',
    score: 2,
    confidence: 65,
    grade: 'B',
    price: 92,
    entryZone: { low: 91.5, high: 92.4 },
    takeProfit: 100,
    takeProfit2: 106,
    tpPct: 8.7,
    tp2Pct: 15.2,
    stopLoss: 87.5,
    slPct: 4.9,
    riskReward: 1.78,
  });

  const hotBullNews = [
    createNewsItem({
      id: 'hot-1',
      title: 'CRWV beats revenue and raises guidance after signing multibillion AI deal',
      catalystType: 'GUIDANCE',
      sentiment: 'BULLISH',
      catalystScore: 90,
      preMarketChangePct: 7.5,
      publishedMs: nowMs - 30 * 60_000,
    }),
  ];

  const boosted = combineTechnicalAndNewsSignal(bullTech, hotBullNews, { nowMs });
  assert.equal(boosted.newsSignal?.alignment, 'CONFIRMS_TECHNICAL');
  assert.equal(boosted.newsSignal?.newsImpactLevel, 'HIGH');
  assert.equal(boosted.signal, 'STRONG BUY');
  assert.ok((boosted.probabilities?.expectedMovePct ?? 0) > (bullTech.probabilities?.expectedMovePct ?? 0));
  assert.equal(boosted.probabilities?.projectedPricePct, boosted.probabilities?.expectedMovePct);
});
