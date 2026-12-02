import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeFundamentals,
  classifyFundamentalScore,
  resolveIndustryProfile,
} from './fundamentalEngine.ts';
import {
  analyzeStockFundamentalsWithPeers,
  buildCandidateSymbolList,
  runFundamentalScreener,
  runFundamentalScreenerChunked,
  sortFundamentalRows,
  toFundamentalScreenerRow,
} from './fundamentalScreener.ts';
import { RawFundamentalData } from '../types/fundamental.ts';

function makeBaseRaw(overrides: Partial<RawFundamentalData> = {}): RawFundamentalData {
  return {
    symbol: 'TEST',
    name: 'Test Corp',
    exchange: 'NASDAQ',
    currency: 'USD',
    price: 100,
    marketCap: 50_000_000_000,
    enterpriseValue: 52_000_000_000,
    sector: 'Technology',
    industry: 'Software - Infrastructure',
    country: 'United States',
    businessSummary: 'Enterprise software provider.',
    employees: 5000,
    latestAnnualPeriod: '2025-12-31',
    latestQuarterlyPeriod: '2026-09-30',
    fetchedAt: new Date().toISOString(),
    sources: ['Yahoo Finance QuoteSummary', 'Yahoo Finance Fundamentals Timeseries'],
    trailingPE: 24,
    forwardPE: 20,
    pegRatio: 1.2,
    priceToSales: 5.5,
    priceToBook: 6.0,
    evToEbitda: 17,
    evToFcf: 20,
    evToRevenue: 5.7,
    dividendYieldPct: 0.5,
    trailingEps: 4.16,
    forwardEps: 5.0,
    negativeTrailingEarnings: false,
    negativeForwardEarnings: false,
    ffo: null,
    ffoPerShare: null,
    priceToFfo: null,
    evToFfo: null,
    affoProxy: null,
    roePct: 28,
    roaPct: 14,
    roicPct: 24,
    grossMarginPct: 76,
    operatingMarginPct: 28,
    netMarginPct: 22,
    ebitdaMarginPct: 32,
    revenueGrowthYoYPct: 18,
    revenueCagr5yPct: 19,
    revenueCagrYears: 5,
    epsGrowthYoYPct: 22,
    epsGrowth5yPct: 21,
    epsGrowthYears: 5,
    forwardEpsGrowthPct: 20,
    forwardRevenueGrowthPct: 17,
    fcfGrowthYoYPct: 24,
    earningsSurprises: [
      { quarter: '2026-09-30', epsActual: 1.15, epsEstimate: 1.05, surprisePct: 9.5 },
      { quarter: '2026-06-30', epsActual: 1.08, epsEstimate: 1.01, surprisePct: 6.9 },
    ],
    debtToEquityRatio: 0.35,
    debtToEbitda: 0.9,
    currentRatio: 2.1,
    quickRatio: 1.9,
    interestCoverage: 22,
    freeCashFlow: 2_500_000_000,
    operatingCashFlow: 2_900_000_000,
    cashToDebtRatio: 1.4,
    totalCash: 7_000_000_000,
    totalDebt: 5_000_000_000,
    ebitda: 3_000_000_000,
    totalRevenue: 9_000_000_000,
    equityToAssetsPct: 48,
    insiderOwnershipPct: 4.2,
    insiderBuyCount6m: 5,
    insiderSellCount6m: 2,
    insiderNetShares6m: 150000,
    insiderNetActivityPct: 0.8,
    institutionalOwnershipPct: 74,
    institutionalCount: 950,
    institutionalChangePct: 3.5,
    sharesOutstanding: 500_000_000,
    shareDilutionYoYPct: -1.6,
    shareBuybackYieldPct: 2.4,
    netBuybackAmount: 1_200_000_000,
    annualHistory: [
      {
        period: '2023-12-31',
        fiscalYear: 2023,
        revenue: 6_400_000_000,
        grossProfit: 4_736_000_000,
        operatingIncome: 1_600_000_000,
        ebit: 1_600_000_000,
        ebitda: 1_900_000_000,
        netIncome: 1_280_000_000,
        eps: 2.5,
        operatingCashFlow: 1_800_000_000,
        capex: -250_000_000,
        freeCashFlow: 1_550_000_000,
        depreciationAmortization: 300_000_000,
        ffo: null,
        totalDebt: 5_500_000_000,
        totalCash: 5_000_000_000,
        totalAssets: 14_000_000_000,
        stockholdersEquity: 8_000_000_000,
        investedCapital: 8_500_000_000,
        sharesDiluted: 515_000_000,
        shareRepurchases: -800_000_000,
        grossMarginPct: 74,
        operatingMarginPct: 25,
        netMarginPct: 20,
        roicPct: 19,
        source: 'yahoo',
      },
      {
        period: '2024-12-31',
        fiscalYear: 2024,
        revenue: 7_600_000_000,
        grossProfit: 5_700_000_000,
        operatingIncome: 2_050_000_000,
        ebit: 2_050_000_000,
        ebitda: 2_400_000_000,
        netIncome: 1_650_000_000,
        eps: 3.3,
        operatingCashFlow: 2_300_000_000,
        capex: -300_000_000,
        freeCashFlow: 2_000_000_000,
        depreciationAmortization: 350_000_000,
        ffo: null,
        totalDebt: 5_200_000_000,
        totalCash: 6_000_000_000,
        totalAssets: 16_000_000_000,
        stockholdersEquity: 9_000_000_000,
        investedCapital: 8_200_000_000,
        sharesDiluted: 508_000_000,
        shareRepurchases: -1_000_000_000,
        grossMarginPct: 75,
        operatingMarginPct: 27,
        netMarginPct: 21.7,
        roicPct: 22,
        source: 'yahoo',
      },
      {
        period: '2025-12-31',
        fiscalYear: 2025,
        revenue: 9_000_000_000,
        grossProfit: 6_840_000_000,
        operatingIncome: 2_520_000_000,
        ebit: 2_520_000_000,
        ebitda: 3_000_000_000,
        netIncome: 1_980_000_000,
        eps: 4.16,
        operatingCashFlow: 2_900_000_000,
        capex: -400_000_000,
        freeCashFlow: 2_500_000_000,
        depreciationAmortization: 480_000_000,
        ffo: null,
        totalDebt: 5_000_000_000,
        totalCash: 7_000_000_000,
        totalAssets: 18_500_000_000,
        stockholdersEquity: 10_500_000_000,
        investedCapital: 8_500_000_000,
        sharesDiluted: 500_000_000,
        shareRepurchases: -1_200_000_000,
        grossMarginPct: 76,
        operatingMarginPct: 28,
        netMarginPct: 22,
        roicPct: 24,
        source: 'yahoo',
      },
    ],
    quarterlyHistory: [],
    ...overrides,
  };
}

test('Score classification bands match 0-100 institutional rubric', () => {
  assert.equal(classifyFundamentalScore(94), 'Exceptional');
  assert.equal(classifyFundamentalScore(83), 'Excellent');
  assert.equal(classifyFundamentalScore(74), 'Good');
  assert.equal(classifyFundamentalScore(63), 'Average');
  assert.equal(classifyFundamentalScore(48), 'Weak');
  assert.equal(classifyFundamentalScore(28), 'Very weak');
});

test('Industry benchmark resolver distinguishes Banks, REITs, Software, Energy, and General', () => {
  assert.equal(resolveIndustryProfile('Financial Services', 'Banks - Diversified').profile, 'FINANCIAL_BANK');
  assert.equal(resolveIndustryProfile('Real Estate', 'REIT - Industrial').profile, 'REAL_ESTATE_REIT');
  assert.equal(resolveIndustryProfile('Technology', 'Software - Infrastructure').profile, 'TECH_SOFTWARE');
  assert.equal(resolveIndustryProfile('Energy', 'Oil & Gas Integrated').profile, 'ENERGY_MATERIALS');
});

test('High-quality software compounder achieves high score and BUY / STRONG BUY CANDIDATE', () => {
  const res = analyzeFundamentals(makeBaseRaw());
  assert.ok(res.totalScore >= 80, `Expected >= 80, got ${res.totalScore}`);
  assert.ok(
    res.explanation.verdictClass === 'STRONG BUY CANDIDATE' ||
      res.explanation.verdictClass === 'BUY CANDIDATE'
  );
  assert.equal(res.competitiveAdvantage.moatRating, 'Wide');
});

test('Negative earnings and high-debt deteriorating company scores Weak/Very weak and flags P/E & PEG as N/A', () => {
  const distressed = makeBaseRaw({
    symbol: 'DEBTCO',
    name: 'Distressed Co',
    trailingPE: null,
    forwardPE: null,
    pegRatio: null,
    trailingEps: -2.4,
    forwardEps: -1.8,
    negativeTrailingEarnings: true,
    negativeForwardEarnings: true,
    priceToSales: 14,
    priceToBook: 9,
    evToEbitda: null,
    evToFcf: null,
    roePct: -42,
    roaPct: -18,
    roicPct: -15,
    grossMarginPct: 11,
    operatingMarginPct: -22,
    netMarginPct: -28,
    ebitdaMarginPct: -15,
    revenueGrowthYoYPct: -18,
    revenueCagr5yPct: -12,
    epsGrowthYoYPct: -45,
    epsGrowth5yPct: -30,
    forwardEpsGrowthPct: -15,
    fcfGrowthYoYPct: -50,
    debtToEquityRatio: 4.5,
    debtToEbitda: null,
    ebitda: -400_000_000,
    freeCashFlow: -650_000_000,
    currentRatio: 0.65,
    quickRatio: 0.45,
    interestCoverage: -2.1,
    cashToDebtRatio: 0.08,
    shareDilutionYoYPct: 16.5,
    shareBuybackYieldPct: 0,
    insiderNetActivityPct: -4.5,
  });

  const res = analyzeFundamentals(distressed);
  assert.ok(res.totalScore < 40, `Expected < 40 for distressed company, got ${res.totalScore}`);
  assert.ok(res.explanation.verdictClass === 'AVOID' || res.explanation.verdictClass === 'WEAK');

  const peField = res.pillars.valuation.find((f) => f.key === 'peRatio');
  const fpeField = res.pillars.valuation.find((f) => f.key === 'forwardPE');
  const pegField = res.pillars.valuation.find((f) => f.key === 'pegRatio');
  assert.equal(peField?.formatted, 'N/A (Neg. EPS)');
  assert.equal(fpeField?.formatted, 'N/A (Neg. Est. EPS)');
  assert.equal(pegField?.formatted, 'N/A (Neg. EPS)');
  assert.equal(peField?.sentiment, 'weak');
});

test('Missing metrics are never treated as zero and are explicitly reported', () => {
  const sparse = makeBaseRaw({
    roicPct: null,
    pegRatio: null,
    interestCoverage: null,
    insiderOwnershipPct: null,
    shareDilutionYoYPct: null,
    earningsSurprises: [],
  });
  const res = analyzeFundamentals(sparse);
  assert.ok(res.missingMetrics.length >= 5);
  assert.ok(res.dataCoveragePct < 100);
  const roicField = res.pillars.profitability.find((f) => f.key === 'roic');
  assert.equal(roicField?.value, null);
  assert.equal(roicField?.formatted, 'N/A');
  assert.equal(roicField?.sentiment, 'unavailable');
});

test('Bank profile skips non-bank metrics and evaluates Equity/Assets without penalizing N/A Debt/EBITDA', () => {
  const bank = makeBaseRaw({
    symbol: 'JPM',
    name: 'JPMorgan Chase & Co.',
    sector: 'Financial Services',
    industry: 'Banks - Diversified',
    grossMarginPct: null,
    ebitdaMarginPct: null,
    ebitda: null,
    freeCashFlow: null,
    debtToEbitda: null,
    debtToEquityRatio: null,
    currentRatio: null,
    quickRatio: null,
    evToEbitda: null,
    evToFcf: null,
    roePct: 18.0,
    roaPct: 1.35,
    operatingMarginPct: 38,
    netMarginPct: 31,
    trailingPE: 13.6,
    forwardPE: 12.6,
    pegRatio: 1.3,
    priceToBook: 1.9,
    equityToAssetsPct: 11.2,
    revenueGrowthYoYPct: 8,
    epsGrowthYoYPct: 12,
  });

  const res = analyzeFundamentals(bank);
  assert.equal(res.benchmarkProfile, 'FINANCIAL_BANK');
  assert.ok(res.totalScore >= 70, `Expected healthy bank score >= 70, got ${res.totalScore}`);
  const eqField = res.pillars.financialHealth.find((f) => f.key === 'equityToAssets');
  assert.ok(eqField && eqField.sentiment === 'strong');
});

test('REIT profile uses P/FFO and EV/FFO and tolerates REIT leverage', () => {
  const reit = makeBaseRaw({
    symbol: 'PLD',
    name: 'Prologis Inc.',
    sector: 'Real Estate',
    industry: 'REIT - Industrial',
    trailingPE: 32,
    forwardPE: 30,
    ffo: 5_200_000_000,
    ffoPerShare: 5.5,
    priceToFfo: 18.2,
    evToFfo: 19.5,
    affoProxy: 4_500_000_000,
    debtToEbitda: 4.8,
    debtToEquityRatio: 0.65,
    roicPct: 7.5,
    roePct: 9.5,
    grossMarginPct: 75,
    operatingMarginPct: 39,
    netMarginPct: 28,
    revenueGrowthYoYPct: 7.5,
    epsGrowthYoYPct: 8.0,
  });

  const res = analyzeFundamentals(reit);
  assert.equal(res.benchmarkProfile, 'REAL_ESTATE_REIT');
  const peField = res.pillars.valuation.find((f) => f.key === 'peRatio');
  assert.equal(peField?.label, 'Price / FFO (REIT)');
  assert.equal(peField?.formatted, '18.20x');
  assert.ok(res.categories.financialHealth.pct >= 55, 'REIT leverage 4.8x should not collapse health score');
});

test('Screener sorting orders correctly across all sort modes', () => {
  const a = toFundamentalScreenerRow(analyzeFundamentals(makeBaseRaw({ symbol: 'HIGH', roePct: 35, revenueGrowthYoYPct: 28 })));
  const b = toFundamentalScreenerRow(analyzeFundamentals(makeBaseRaw({ symbol: 'LOW', roePct: 2, revenueGrowthYoYPct: -8, trailingPE: 55, operatingMarginPct: 2 })));
  const byScoreDesc = sortFundamentalRows([b, a], 'score_desc');
  assert.equal(byScoreDesc[0].symbol, 'HIGH');
  const byScoreAsc = sortFundamentalRows([a, b], 'score_asc');
  assert.equal(byScoreAsc[0].symbol, 'LOW');
  const byGrowth = sortFundamentalRows([b, a], 'growth_desc');
  assert.equal(byGrowth[0].symbol, 'HIGH');
});

test('Live integration: analyzes AAPL (Tech), JPM (Bank), PLD (REIT), and RIVN (Negative EPS) using real APIs', async () => {
  const [aapl, jpm, pld, rivn] = await Promise.all([
    analyzeStockFundamentalsWithPeers('AAPL'),
    analyzeStockFundamentalsWithPeers('JPM'),
    analyzeStockFundamentalsWithPeers('PLD'),
    analyzeStockFundamentalsWithPeers('RIVN'),
  ]);

  assert.ok(aapl && aapl.raw.price && aapl.raw.price > 0, 'AAPL live price must load');
  assert.ok(aapl.raw.annualHistory.length >= 4, 'AAPL should have multi-year annual history');
  assert.ok(aapl.peers.length >= 1, 'AAPL should load real industry peers');
  assert.ok(aapl.totalScore >= 55, `AAPL score expected >= 55, got ${aapl.totalScore}`);

  assert.ok(jpm && jpm.benchmarkProfile === 'FINANCIAL_BANK', 'JPM must resolve to FINANCIAL_BANK');
  assert.ok(jpm.totalScore >= 50, `JPM bank score expected >= 50, got ${jpm.totalScore}`);

  assert.ok(pld && pld.benchmarkProfile === 'REAL_ESTATE_REIT', 'PLD must resolve to REAL_ESTATE_REIT');
  assert.ok(pld.raw.ffo !== null && pld.raw.ffo > 0, 'PLD should compute live FFO from Net Income + D&A');

  assert.ok(rivn && rivn.raw.negativeTrailingEarnings, 'RIVN should detect negative trailing earnings');
  const rivnPe = rivn.pillars.valuation.find((f) => f.key === 'peRatio');
  assert.equal(rivnPe?.formatted, 'N/A (Neg. EPS)');
});

test('Live integration: Fundamental Screener returns Good Stocks and Bad Stocks with working filters & sort', async () => {
  const goodRows = await runFundamentalScreener({
    qualityFilter: 'good',
    marketCap: 'MEGA',
    industry: 'Technology',
    country: 'ALL',
    minScore: 60,
    maxScore: null,
    minRevenueGrowthPct: null,
    minEpsGrowthPct: null,
    maxPE: null,
    maxForwardPE: null,
    maxPEG: null,
    minROIC: null,
    maxDebtToEbitda: null,
    sortBy: 'score_desc',
    maxScan: 20,
  });

  assert.ok(goodRows.length >= 1, 'Good Tech Mega-cap scan should return matches');
  for (let i = 1; i < goodRows.length; i++) {
    assert.ok(goodRows[i - 1].fundamentalScore >= goodRows[i].fundamentalScore);
  }

  const badRows = await runFundamentalScreener({
    qualityFilter: 'bad',
    marketCap: 'ALL',
    industry: 'ALL',
    country: 'ALL',
    minScore: null,
    maxScore: 65,
    minRevenueGrowthPct: null,
    minEpsGrowthPct: null,
    maxPE: null,
    maxForwardPE: null,
    maxPEG: null,
    minROIC: null,
    maxDebtToEbitda: null,
    sortBy: 'score_asc',
    maxScan: 30,
  });

  assert.ok(badRows.length >= 1, 'Bad stocks scan should identify weak/negative-FCF/dilutive equities');
  for (let i = 1; i < badRows.length; i++) {
    assert.ok(badRows[i - 1].fundamentalScore <= badRows[i].fundamentalScore);
  }
});

test('Live integration: Whole US market candidate loading and chunked startOffset/nextOffset scanning', async () => {
  const { symbols, universeSource } = await buildCandidateSymbolList({
    qualityFilter: 'all',
    marketCap: 'ALL',
    industry: 'ALL',
    country: 'ALL',
    minScore: null,
    maxScore: null,
    minRevenueGrowthPct: null,
    minEpsGrowthPct: null,
    maxPE: null,
    maxForwardPE: null,
    maxPEG: null,
    minROIC: null,
    maxDebtToEbitda: null,
    sortBy: 'score_desc',
    universeScope: 'whole_market',
  });

  if (universeSource !== 'fallback') {
    assert.ok(
      symbols.length >= 15000,
      `Expected >= 15000 whole-market US symbols matching regular screener, got ${symbols.length} (${universeSource})`
    );
  } else {
    assert.ok(symbols.length >= 150);
  }
  assert.ok(!symbols.includes('BTC-USD'), 'Crypto should be excluded from equity fundamental screener');

  const chunk1 = await runFundamentalScreenerChunked({
    qualityFilter: 'all',
    marketCap: 'ALL',
    industry: 'ALL',
    country: 'ALL',
    minScore: null,
    maxScore: null,
    minRevenueGrowthPct: null,
    minEpsGrowthPct: null,
    maxPE: null,
    maxForwardPE: null,
    maxPEG: null,
    minROIC: null,
    maxDebtToEbitda: null,
    sortBy: 'score_desc',
    universeScope: 'whole_market',
    maxScan: 30,
    startOffset: 0,
    chunkMs: 2500,
  });

  assert.ok(chunk1.total === 30);
  assert.ok(chunk1.analyzed > 0);
  if (chunk1.hasMore) {
    assert.equal(chunk1.nextOffset, chunk1.analyzed);
    const chunk2 = await runFundamentalScreenerChunked({
      qualityFilter: 'all',
      marketCap: 'ALL',
      industry: 'ALL',
      country: 'ALL',
      minScore: null,
      maxScore: null,
      minRevenueGrowthPct: null,
      minEpsGrowthPct: null,
      maxPE: null,
      maxForwardPE: null,
      maxPEG: null,
      minROIC: null,
      maxDebtToEbitda: null,
      sortBy: 'score_desc',
      universeScope: 'whole_market',
      maxScan: 30,
      startOffset: chunk1.nextOffset,
      chunkMs: 15000,
    });
    assert.ok(chunk2.analyzed >= chunk1.nextOffset);
  }
});
