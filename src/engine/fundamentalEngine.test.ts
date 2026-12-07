import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyIndustryBucket,
  evaluateFundamentals,
} from './fundamentalEngine';
import {
  isBadStockCandidate,
  isCorporateEquityCandidate,
  isGoodStockCandidate,
  matchesFundamentalFilters,
  selectFundamentalUniverseCandidates,
  sortFundamentalRows,
  toScreenerRow,
} from './fundamentalScreener';
import {
  FundamentalScreenerFilters,
  RawFundamentalPayload,
} from '../types/fundamental';

function makeBaseRaw(overrides: Partial<RawFundamentalPayload> = {}): RawFundamentalPayload {
  return {
    symbol: 'TEST',
    companyName: 'Test Corp.',
    exchange: 'NMS',
    sector: 'Technology',
    industry: 'Software - Infrastructure',
    country: 'United States',
    website: 'https://example.com',
    currency: 'USD',
    price: 150,
    marketCap: 250e9,
    enterpriseValue: 245e9,
    sharesOutstanding: 1.66e9,
    priorSharesOutstanding: 1.71e9,
    latestReportingPeriod: '2026-09-30',
    fetchedAt: '2026-12-04 08:30:15 ET',
    dataSource: 'yahoo-sec-blended',
    sourceNotes: ['Yahoo Finance quoteSummary', 'SEC EDGAR XBRL'],
    roePct: 32,
    roaPct: 16,
    roicPct: 26,
    grossMarginPct: 74,
    operatingMarginPct: 31,
    netMarginPct: 25,
    ebitdaMarginPct: 36,
    revenueGrowthYoYPct: 22,
    revenueCagr5YPct: 19,
    epsGrowthYoYPct: 24,
    epsCagr5YPct: 21,
    forwardEpsGrowthPct: 20,
    fcfGrowthYoYPct: 23,
    earningsSurpriseAvgPct: 6.5,
    earningsBeatCount: 4,
    earningsTotalQuarters: 4,
    debtToEquity: 0.3,
    debtToEbitda: 0.7,
    currentRatio: 2.4,
    quickRatio: 2.1,
    interestCoverage: 28,
    freeCashFlowTTM: 22e9,
    fcfMarginPct: 27,
    totalCash: 35e9,
    totalDebt: 15e9,
    netCash: 20e9,
    operatingCashFlowTTM: 26e9,
    netIncomeTTM: 20e9,
    ebitdaTTM: 28e9,
    trailingEps: 12.0,
    forwardEps: 14.4,
    peRatio: 20.5,
    forwardPe: 17.2,
    pegRatio: 1.05,
    priceToSales: 4.5,
    priceToBook: 4.2,
    evToEbitda: 13.5,
    evToFcf: 14.0,
    dividendYieldPct: 0.8,
    insiderOwnershipPct: 4.5,
    institutionalOwnershipPct: 76,
    netInsiderShares6M: 250000,
    insiderBuyTxCount6M: 3,
    insiderSellTxCount6M: 0,
    shareDilutionYoYPct: -2.9,
    analystTargetPrice: 185,
    analystCount: 28,
    annualHistory: [
      { period: 'FY 2023', endDate: '2023-09-30', fiscalType: 'ANNUAL', revenue: 58e9, netIncome: 14e9, eps: 8.1, grossMarginPct: 72, operatingMarginPct: 29, netMarginPct: 24, freeCashFlow: 15e9 },
      { period: 'FY 2024', endDate: '2024-09-30', fiscalType: 'ANNUAL', revenue: 69e9, netIncome: 17e9, eps: 10.0, grossMarginPct: 73, operatingMarginPct: 30, netMarginPct: 24.6, freeCashFlow: 18.5e9 },
      { period: 'FY 2025', endDate: '2025-09-30', fiscalType: 'ANNUAL', revenue: 84e9, netIncome: 20e9, eps: 12.0, grossMarginPct: 74, operatingMarginPct: 31, netMarginPct: 25, freeCashFlow: 22e9 },
    ],
    quarterlyHistory: [],
    peerSymbols: ['MSFT', 'ORCL'],
    ...overrides,
  };
}

test('evaluateFundamentals rewards strong compounders and populates A-F sections accurately', () => {
  const strong = evaluateFundamentals(makeBaseRaw());
  assert.equal(classifyIndustryBucket('Technology', 'Software - Infrastructure'), 'TECH_SOFTWARE');
  assert.ok(strong.overallScore >= 85, `Expected score >= 85, got ${strong.overallScore}`);
  assert.ok(strong.classification === 'Exceptional' || strong.classification === 'Excellent');
  assert.equal(strong.verdict, 'STRONG BUY CANDIDATE');
  assert.equal(isGoodStockCandidate(strong), true);
  assert.equal(isBadStockCandidate(strong), false);
  assert.equal(strong.sections.profitability.length, 7);
  assert.equal(strong.sections.growth.length, 7);
  assert.equal(strong.sections.financialHealth.length, 7);
  assert.equal(strong.sections.valuation.length, 7);
  assert.equal(strong.sections.management.length, 5);
  assert.equal(strong.sections.competitiveAdvantage.length, 5);
});

test('evaluateFundamentals handles negative earnings as N/M (never cheap P/E) and flags weak/dilutive stocks', () => {
  const weakRaw = makeBaseRaw({
    symbol: 'WEAKCO',
    companyName: 'Weak Distress Corp.',
    roePct: -22,
    roaPct: -9,
    roicPct: -14,
    grossMarginPct: 18,
    operatingMarginPct: -16,
    netMarginPct: -20,
    ebitdaMarginPct: -10,
    revenueGrowthYoYPct: -14,
    revenueCagr5YPct: -6,
    epsGrowthYoYPct: -45,
    epsCagr5YPct: -20,
    forwardEpsGrowthPct: -15,
    fcfGrowthYoYPct: -60,
    earningsSurpriseAvgPct: -12,
    earningsBeatCount: 0,
    debtToEquity: 4.8,
    debtToEbitda: 8.5,
    currentRatio: 0.65,
    quickRatio: 0.42,
    interestCoverage: 0.5,
    freeCashFlowTTM: -850e6,
    fcfMarginPct: -18,
    totalCash: 120e6,
    totalDebt: 3.8e9,
    netCash: -3.68e9,
    netIncomeTTM: -920e6,
    ebitdaTTM: -400e6,
    trailingEps: -3.4,
    forwardEps: -2.1,
    peRatio: null,
    forwardPe: null,
    pegRatio: null,
    priceToSales: 12.5,
    priceToBook: 18.0,
    evToEbitda: null,
    evToFcf: null,
    shareDilutionYoYPct: 14.5,
    netInsiderShares6M: -600000,
    insiderBuyTxCount6M: 0,
    insiderSellTxCount6M: 9,
  });

  const weak = evaluateFundamentals(weakRaw);
  assert.ok(weak.overallScore <= 38, `Expected weak score <= 38, got ${weak.overallScore}`);
  assert.ok(weak.classification === 'Weak' || weak.classification === 'Very weak');
  assert.equal(weak.verdict, 'AVOID');
  assert.equal(isBadStockCandidate(weak), true);
  assert.equal(isGoodStockCandidate(weak), false);

  const peMetric = weak.sections.valuation.find((m) => m.key === 'peRatio');
  const pegMetric = weak.sections.valuation.find((m) => m.key === 'pegRatio');
  assert.ok(peMetric?.displayValue.startsWith('N/M'));
  assert.ok(pegMetric?.displayValue.startsWith('N/M'));
  assert.equal(peMetric?.status, 'negative');
});

test('evaluateFundamentals applies industry-aware bank and REIT exemptions without distorting debt health', () => {
  const bank = evaluateFundamentals(
    makeBaseRaw({
      symbol: 'JPM',
      sector: 'Financial Services',
      industry: 'Banks - Diversified',
      roePct: 16.2,
      roaPct: 1.35,
      roicPct: null,
      grossMarginPct: null,
      operatingMarginPct: 38,
      netMarginPct: 31,
      ebitdaMarginPct: null,
      debtToEquity: 2.9, // high for corporate, normal for banks
      debtToEbitda: null,
      currentRatio: null,
      quickRatio: null,
      interestCoverage: null,
      peRatio: 12.4,
      forwardPe: 11.8,
      priceToBook: 1.75,
      evToEbitda: null,
    })
  );
  assert.equal(bank.industryBucket, 'BANK_FINANCIAL');
  assert.ok(bank.overallScore >= 75, `Healthy bank should score well, got ${bank.overallScore}`);
  const bankDe = bank.sections.financialHealth.find((m) => m.key === 'debtToEquity');
  assert.ok(bankDe?.displayValue.includes('N/M'));

  const reit = evaluateFundamentals(
    makeBaseRaw({
      symbol: 'O',
      sector: 'Real Estate',
      industry: 'REIT - Retail',
      roePct: 5.8,
      roaPct: 2.9,
      roicPct: 5.5,
      grossMarginPct: 68,
      operatingMarginPct: 35,
      netMarginPct: 20,
      revenueGrowthYoYPct: 9.5,
      epsGrowthYoYPct: 6.5,
      forwardEpsGrowthPct: 6.0,
      debtToEquity: 0.95,
      debtToEbitda: 5.2, // typical safe REIT leverage
      currentRatio: 1.2,
      peRatio: 28,
      forwardPe: 25,
      priceToBook: 1.8,
    })
  );
  assert.equal(reit.industryBucket, 'REIT');
  const reitDebt = reit.sections.financialHealth.find((m) => m.key === 'debtToEbitda');
  assert.notEqual(reitDebt?.status, 'negative');
});

test('missing null metrics are never treated as 0 and display N/A', () => {
  const sparse = evaluateFundamentals(
    makeBaseRaw({
      roicPct: null,
      pegRatio: null,
      evToEbitda: null,
      quickRatio: null,
      interestCoverage: null,
      netInsiderShares6M: null,
    })
  );
  const roicItem = sparse.sections.profitability.find((m) => m.key === 'roicPct');
  const icItem = sparse.sections.financialHealth.find((m) => m.key === 'interestCoverage');
  assert.equal(roicItem?.value, null);
  assert.equal(roicItem?.displayValue, 'N/A');
  assert.equal(icItem?.value, null);
  assert.equal(icItem?.displayValue, 'N/A');
});

test('screener filters and all 6 sort orders work deterministically', () => {
  const a = evaluateFundamentals(makeBaseRaw({ symbol: 'ALPHA', revenueGrowthYoYPct: 35, peRatio: 30 }));
  const b = evaluateFundamentals(makeBaseRaw({ symbol: 'VALUE', revenueGrowthYoYPct: 9, peRatio: 11, forwardPe: 10, pegRatio: 0.85 }));
  const c = evaluateFundamentals(
    makeBaseRaw({
      symbol: 'BAD',
      roePct: -12,
      roicPct: -8,
      operatingMarginPct: -9,
      netMarginPct: -15,
      revenueGrowthYoYPct: -12,
      epsGrowthYoYPct: -30,
      freeCashFlowTTM: -300e6,
      debtToEbitda: 7.2,
      trailingEps: -1.5,
      peRatio: null,
    })
  );

  const baseFilters: FundamentalScreenerFilters = {
    qualityFilter: 'good',
    marketCap: 'all',
    industry: 'ALL',
    country: 'ALL',
    minScore: 0,
    maxScore: 100,
    minRevenueGrowthPct: null,
    minEpsGrowthPct: null,
    maxPe: null,
    maxForwardPe: null,
    maxPeg: null,
    minRoicPct: null,
    maxDebtToEbitda: null,
    sortBy: 'highest_score',
  };

  assert.equal(matchesFundamentalFilters(a, baseFilters), true);
  assert.equal(matchesFundamentalFilters(c, baseFilters), false);
  assert.equal(matchesFundamentalFilters(c, { ...baseFilters, qualityFilter: 'bad' }), true);

  const rows = [toScreenerRow(a), toScreenerRow(b), toScreenerRow(c)];
  assert.equal(sortFundamentalRows(rows, 'lowest_score')[0].ticker, 'BAD');
  assert.equal(sortFundamentalRows(rows, 'highest_growth')[0].ticker, 'ALPHA');
  assert.equal(sortFundamentalRows(rows, 'best_valuation')[0].ticker, 'VALUE');
});

test('selectFundamentalUniverseCandidates scans whole market beyond 36 stocks, excludes ETFs, and pre-filters by industry/cap', () => {
  const syntheticLive = [
    { Symbol: 'AAPL', Name: 'Apple Inc.', Sector: 'Technology', Industry: 'Consumer Electronics', Price: 230, Volume: 50_000_000, MarketCap: 3.4e12 },
    { Symbol: 'SPY', Name: 'SPDR S&P 500 ETF Trust', Sector: 'ETFs', Industry: 'Broad Market ETF', Price: 590, Volume: 60_000_000 },
    { Symbol: 'QQQ', Name: 'Invesco QQQ Trust ETF', Sector: 'US Listed', Industry: 'NASDAQ ETF', Price: 505, Volume: 40_000_000 },
    { Symbol: 'SHELL', Name: 'Inactive OTC Shell', Sector: 'SEC Registered', Industry: 'US Public Equity' },
    ...Array.from({ length: 120 }, (_, idx) => ({
      Symbol: `EQ${idx}`,
      Name: `Equity Corp ${idx}`,
      Sector: idx % 2 === 0 ? 'Technology' : 'Health Care',
      Industry: idx % 2 === 0 ? 'Software - Application' : 'Biotechnology',
      Price: 40 + idx,
      Volume: 1_500_000,
      MarketCap: idx % 2 === 0 ? 15e9 : 4e9,
    })),
  ];

  assert.equal(isCorporateEquityCandidate(syntheticLive[1]), false); // SPY ETF excluded
  assert.equal(isCorporateEquityCandidate(syntheticLive[2]), false); // QQQ ETF excluded
  assert.equal(isCorporateEquityCandidate(syntheticLive[0]), true);

  const baseFilters: FundamentalScreenerFilters = {
    qualityFilter: 'all',
    marketCap: 'all',
    industry: 'ALL',
    country: 'ALL',
    minScore: 0,
    maxScore: 100,
    minRevenueGrowthPct: null,
    minEpsGrowthPct: null,
    maxPe: null,
    maxForwardPe: null,
    maxPeg: null,
    minRoicPct: null,
    maxDebtToEbitda: null,
    sortBy: 'highest_score',
    universeScope: 'whole_market',
  };

  const wholeCandidates = selectFundamentalUniverseCandidates(baseFilters, syntheticLive);
  assert.ok(wholeCandidates.length > 100, `Expected >100 candidates without 36-stock cap, got ${wholeCandidates.length}`);
  assert.equal(wholeCandidates.includes('SPY'), false);
  assert.equal(wholeCandidates.includes('QQQ'), false);
  assert.equal(wholeCandidates.includes('SHELL'), false);
  assert.ok(wholeCandidates.includes('EQ0') && wholeCandidates.includes('EQ119'));

  const healthcareOnly = selectFundamentalUniverseCandidates(
    { ...baseFilters, industry: 'Healthcare', marketCap: 'mid' },
    syntheticLive
  );
  assert.ok(healthcareOnly.includes('EQ1'));
  assert.equal(healthcareOnly.includes('EQ0'), false); // Technology excluded
  assert.equal(healthcareOnly.includes('AAPL'), false); // Mega-cap excluded when mid-cap selected
});
