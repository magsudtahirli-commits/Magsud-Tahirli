export type FundamentalQualityClass =
  | 'Exceptional'
  | 'Excellent'
  | 'Good'
  | 'Average'
  | 'Weak'
  | 'Very weak';

export type FundamentalVerdictClass =
  | 'STRONG BUY CANDIDATE'
  | 'BUY CANDIDATE'
  | 'NEUTRAL'
  | 'WEAK'
  | 'AVOID';

export type IndustryBenchmarkProfile =
  | 'TECH_SOFTWARE'
  | 'TECH_HARDWARE_SEMI'
  | 'FINANCIAL_BANK'
  | 'REAL_ESTATE_REIT'
  | 'HEALTHCARE_BIOTECH'
  | 'ENERGY_MATERIALS'
  | 'CONSUMER_DEFENSIVE'
  | 'CONSUMER_CYCLICAL_GROWTH'
  | 'INDUSTRIALS'
  | 'UTILITIES_TELECOM'
  | 'GENERAL';

export type MetricSentiment = 'strong' | 'average' | 'weak' | 'unavailable';

export interface FundamentalMetricField {
  key: string;
  label: string;
  value: number | null;
  formatted: string;
  sentiment: MetricSentiment;
  basis: 'trailing' | 'forward' | 'historical' | 'point-in-time' | 'derived';
  note?: string;
  unavailableReason?: string;
}

export interface EarningsSurprisePoint {
  quarter: string;
  epsActual: number | null;
  epsEstimate: number | null;
  surprisePct: number | null;
}

export interface AnnualFinancialPoint {
  period: string;
  fiscalYear: number;
  revenue: number | null;
  grossProfit: number | null;
  operatingIncome: number | null;
  ebit: number | null;
  ebitda: number | null;
  netIncome: number | null;
  eps: number | null;
  operatingCashFlow: number | null;
  capex: number | null;
  freeCashFlow: number | null;
  depreciationAmortization: number | null;
  ffo: number | null;
  totalDebt: number | null;
  totalCash: number | null;
  totalAssets: number | null;
  stockholdersEquity: number | null;
  investedCapital: number | null;
  sharesDiluted: number | null;
  shareRepurchases: number | null;
  grossMarginPct: number | null;
  operatingMarginPct: number | null;
  netMarginPct: number | null;
  roicPct: number | null;
  source: 'yahoo' | 'sec-edgar';
}

export interface QuarterlyFinancialPoint {
  period: string;
  revenue: number | null;
  grossProfit: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  eps: number | null;
  operatingCashFlow: number | null;
  freeCashFlow: number | null;
  sharesDiluted: number | null;
  grossMarginPct: number | null;
  operatingMarginPct: number | null;
  netMarginPct: number | null;
}

export interface RawFundamentalData {
  symbol: string;
  name: string;
  exchange: string | null;
  currency: string;
  price: number | null;
  marketCap: number | null;
  enterpriseValue: number | null;
  sector: string | null;
  industry: string | null;
  country: string | null;
  businessSummary: string | null;
  employees: number | null;

  // Reporting periods & freshness
  latestAnnualPeriod: string | null;
  latestQuarterlyPeriod: string | null;
  fetchedAt: string;
  sources: string[];

  // Trailing & Forward Valuation
  trailingPE: number | null;
  forwardPE: number | null;
  pegRatio: number | null;
  priceToSales: number | null;
  priceToBook: number | null;
  evToEbitda: number | null;
  evToFcf: number | null;
  evToRevenue: number | null;
  dividendYieldPct: number | null;
  trailingEps: number | null;
  forwardEps: number | null;
  negativeTrailingEarnings: boolean;
  negativeForwardEarnings: boolean;

  // REIT-specific FFO / AFFO metrics (null for non-REITs or unavailable)
  ffo: number | null;
  ffoPerShare: number | null;
  priceToFfo: number | null;
  evToFfo: number | null;
  affoProxy: number | null;

  // Profitability (in % e.g., 27.6 = 27.6%, or null)
  roePct: number | null;
  roaPct: number | null;
  roicPct: number | null;
  grossMarginPct: number | null;
  operatingMarginPct: number | null;
  netMarginPct: number | null;
  ebitdaMarginPct: number | null;

  // Growth (in % e.g., 11.7 = +11.7%, or null)
  revenueGrowthYoYPct: number | null;
  revenueCagr5yPct: number | null;
  revenueCagrYears: number | null;
  epsGrowthYoYPct: number | null;
  epsGrowth5yPct: number | null;
  epsGrowthYears: number | null;
  forwardEpsGrowthPct: number | null;
  forwardRevenueGrowthPct: number | null;
  fcfGrowthYoYPct: number | null;
  earningsSurprises: EarningsSurprisePoint[];

  // Financial Health
  debtToEquityRatio: number | null; // ratio e.g. 0.84x (normalized from Yahoo's % figure)
  debtToEbitda: number | null;
  currentRatio: number | null;
  quickRatio: number | null;
  interestCoverage: number | null;
  freeCashFlow: number | null;
  operatingCashFlow: number | null;
  cashToDebtRatio: number | null;
  totalCash: number | null;
  totalDebt: number | null;
  ebitda: number | null;
  totalRevenue: number | null;
  equityToAssetsPct: number | null;

  // Management & Ownership
  insiderOwnershipPct: number | null;
  insiderBuyCount6m: number | null;
  insiderSellCount6m: number | null;
  insiderNetShares6m: number | null;
  insiderNetActivityPct: number | null;
  institutionalOwnershipPct: number | null;
  institutionalCount: number | null;
  institutionalChangePct: number | null;
  sharesOutstanding: number | null;
  shareDilutionYoYPct: number | null; // positive = dilution, negative = net share reduction
  shareBuybackYieldPct: number | null;
  netBuybackAmount: number | null;

  // Historical series
  annualHistory: AnnualFinancialPoint[];
  quarterlyHistory: QuarterlyFinancialPoint[];
}

export interface CategoryScoreDetail {
  score: number;
  maxScore: number;
  pct: number;
  metricsUsed: number;
  metricsTotal: number;
  summary: string;
}

export interface CompetitiveAdvantageAnalysis {
  grossMarginConsistencyScore: number | null;
  grossMarginStdDevPct: number | null;
  roicConsistencyScore: number | null;
  roicAvgPct: number | null;
  revenueStabilityScore: number | null;
  revenueGrowthYearsPositive: number | null;
  revenueYearsObserved: number;
  marketShareTrend: string;
  customerConcentration: string;
  competitivePositioning: string;
  moatRating: 'Wide' | 'Narrow' | 'Weak / None' | 'Insufficient Data';
}

export interface FundamentalAIExplanation {
  verdictClass: FundamentalVerdictClass;
  overallVerdict: string;
  biggestStrengths: string[];
  biggestWeaknesses: string[];
  financialHealthAssessment: string;
  earningsGrowthSustainability: string;
  valuationAssessment: string;
  competitiveAdvantageAssessment: string;
  potentialRisks: string[];
  competitorComparisonSummary: string;
  disclaimer: string;
}

export interface FundamentalPeerComparison {
  symbol: string;
  name: string;
  price: number | null;
  marketCap: number | null;
  peRatio: number | null;
  forwardPE: number | null;
  grossMarginPct: number | null;
  operatingMarginPct: number | null;
  roicPct: number | null;
  revenueGrowthYoYPct: number | null;
  debtToEbitda: number | null;
  fundamentalScore: number;
  classification: FundamentalQualityClass;
  verdictClass: FundamentalVerdictClass;
}

export interface FundamentalAnalysisResult {
  raw: RawFundamentalData;
  benchmarkProfile: IndustryBenchmarkProfile;
  benchmarkLabel: string;
  totalScore: number;
  classification: FundamentalQualityClass;
  categories: {
    profitability: CategoryScoreDetail;
    growth: CategoryScoreDetail;
    financialHealth: CategoryScoreDetail;
    valuation: CategoryScoreDetail;
    management: CategoryScoreDetail;
  };
  pillars: {
    valuation: FundamentalMetricField[];
    profitability: FundamentalMetricField[];
    growth: FundamentalMetricField[];
    financialHealth: FundamentalMetricField[];
    management: FundamentalMetricField[];
  };
  competitiveAdvantage: CompetitiveAdvantageAnalysis;
  explanation: FundamentalAIExplanation;
  peers: FundamentalPeerComparison[];
  missingMetrics: string[];
  dataCoveragePct: number;
  rankingReasons: string[];
}

export type FundamentalQualityFilter = 'good' | 'bad' | 'all';

export type MarketCapBucket = 'ALL' | 'MEGA' | 'LARGE' | 'MID' | 'SMALL';

export type FundamentalSortBy =
  | 'score_desc'
  | 'score_asc'
  | 'growth_desc'
  | 'valuation_desc'
  | 'profitability_desc'
  | 'health_desc';

export interface FundamentalScreenerFilters {
  qualityFilter: FundamentalQualityFilter;
  marketCap: MarketCapBucket;
  industry: string; // 'ALL' or sector/industry keyword
  country: string; // 'ALL' or country name
  minScore: number | null;
  maxScore: number | null;
  minRevenueGrowthPct: number | null;
  minEpsGrowthPct: number | null;
  maxPE: number | null;
  maxForwardPE: number | null;
  maxPEG: number | null;
  minROIC: number | null;
  maxDebtToEbitda: number | null;
  sortBy: FundamentalSortBy;
  universeScope?: 'whole_market' | 'benchmark';
  maxScan?: number;
  startOffset?: number;
  chunkMs?: number;
}

export interface FundamentalScreenerRow {
  symbol: string;
  name: string;
  sector: string;
  industry: string;
  country: string;
  benchmarkLabel: string;
  price: number | null;
  marketCap: number | null;
  fundamentalScore: number;
  classification: FundamentalQualityClass;
  verdictClass: FundamentalVerdictClass;
  valuationScore: number; // /20
  profitabilityScore: number; // /25
  growthScore: number; // /25
  financialHealthScore: number; // /20
  managementScore: number; // /10
  revenueGrowthYoYPct: number | null;
  epsGrowthYoYPct: number | null;
  peRatio: number | null;
  forwardPE: number | null;
  pegRatio: number | null;
  roicPct: number | null;
  debtToEbitda: number | null;
  freeCashFlow: number | null;
  grossMarginPct: number | null;
  netMarginPct: number | null;
  shareDilutionYoYPct: number | null;
  latestPeriod: string | null;
  dataCoveragePct: number;
  mainReasons: string[];
}
