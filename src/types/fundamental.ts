export type FundamentalPeriodType =
  | 'TTM'
  | 'FY'
  | 'MRQ'
  | 'FORWARD'
  | 'CURRENT'
  | 'MULTI_YEAR';

export type FundamentalMetricStatus = 'positive' | 'negative' | 'neutral';

export type FundamentalMetricUnit =
  | 'pct'
  | 'ratio'
  | 'multiple'
  | 'currency'
  | 'compact_currency'
  | 'shares'
  | 'text';

export interface FundamentalMetricItem {
  key: string;
  label: string;
  value: number | null;
  displayValue: string;
  unit: FundamentalMetricUnit;
  periodType: FundamentalPeriodType;
  periodLabel: string;
  status: FundamentalMetricStatus;
  benchmarkNote: string;
  notMeaningfulReason?: string;
}

export type IndustryBucket =
  | 'BANK_FINANCIAL'
  | 'REIT'
  | 'TECH_SOFTWARE'
  | 'SEMICONDUCTOR'
  | 'HEALTHCARE_BIOTECH'
  | 'INDUSTRIAL_MANUFACTURING'
  | 'ENERGY_COMMODITIES'
  | 'UTILITIES'
  | 'CONSUMER_RETAIL'
  | 'GENERAL';

export type FundamentalClassification =
  | 'Exceptional'
  | 'Excellent'
  | 'Good'
  | 'Average'
  | 'Weak'
  | 'Very weak';

export type FundamentalVerdict =
  | 'STRONG BUY CANDIDATE'
  | 'BUY CANDIDATE'
  | 'NEUTRAL'
  | 'WEAK'
  | 'AVOID';

export interface FundamentalCategoryScore {
  key: 'profitability' | 'growth' | 'financialHealth' | 'valuation' | 'management';
  label: string;
  weight: number; // Max points (25, 25, 20, 20, 10)
  score: number; // Points earned out of weight
  normalizedPct: number; // 0-100 within this category
  availableMetrics: number;
  totalMetrics: number;
  summary: string;
}

export interface FundamentalHistoryPoint {
  period: string; // e.g. '2025-Q4' or 'FY 2025'
  endDate: string;
  fiscalType: 'QUARTERLY' | 'ANNUAL';
  revenue: number | null;
  netIncome: number | null;
  eps: number | null;
  grossMarginPct: number | null;
  operatingMarginPct: number | null;
  netMarginPct: number | null;
  freeCashFlow: number | null;
}

export interface CompetitorComparison {
  symbol: string;
  companyName: string;
  price: number | null;
  marketCap: number | null;
  overallScore: number | null;
  classification: FundamentalClassification | null;
  peRatio: number | null;
  forwardPe: number | null;
  revenueGrowthYoYPct: number | null;
  operatingMarginPct: number | null;
  roicPct: number | null;
}

export interface FundamentalThesis {
  verdict: FundamentalVerdict;
  headline: string;
  biggestStrengths: string[];
  biggestWeaknesses: string[];
  financialHealthAssessment: string;
  earningsSustainability: string;
  valuationVerdict: string;
  competitiveAdvantage: string;
  keyRisks: string[];
  source: 'fundamental-engine' | 'gemini-ai';
}

export interface RawFundamentalPayload {
  symbol: string;
  companyName: string;
  exchange: string | null;
  sector: string | null;
  industry: string | null;
  country: string | null;
  website: string | null;
  currency: string;
  price: number | null;
  marketCap: number | null;
  enterpriseValue: number | null;
  sharesOutstanding: number | null;
  priorSharesOutstanding: number | null;
  latestReportingPeriod: string | null;
  fetchedAt: string; // YYYY-MM-DD HH:MM:SS ET
  dataSource: 'yahoo-finance' | 'sec-edgar' | 'yahoo-sec-blended';
  sourceNotes: string[];

  // Profitability
  roePct: number | null;
  roaPct: number | null;
  roicPct: number | null;
  grossMarginPct: number | null;
  operatingMarginPct: number | null;
  netMarginPct: number | null;
  ebitdaMarginPct: number | null;

  // Growth & Estimates
  revenueGrowthYoYPct: number | null;
  revenueCagr5YPct: number | null;
  epsGrowthYoYPct: number | null;
  epsCagr5YPct: number | null;
  forwardEpsGrowthPct: number | null;
  fcfGrowthYoYPct: number | null;
  earningsSurpriseAvgPct: number | null;
  earningsBeatCount: number | null;
  earningsTotalQuarters: number | null;

  // Financial Health & Cash Flow
  debtToEquity: number | null; // Ratio e.g. 0.45 (not %, normalized carefully)
  debtToEbitda: number | null;
  currentRatio: number | null;
  quickRatio: number | null;
  interestCoverage: number | null;
  freeCashFlowTTM: number | null;
  fcfMarginPct: number | null;
  totalCash: number | null;
  totalDebt: number | null;
  netCash: number | null;
  operatingCashFlowTTM: number | null;
  netIncomeTTM: number | null;
  ebitdaTTM: number | null;

  // Valuation
  trailingEps: number | null;
  forwardEps: number | null;
  peRatio: number | null;
  forwardPe: number | null;
  pegRatio: number | null;
  priceToSales: number | null;
  priceToBook: number | null;
  evToEbitda: number | null;
  evToFcf: number | null;
  dividendYieldPct: number | null;

  // Ownership & Capital Allocation
  insiderOwnershipPct: number | null;
  institutionalOwnershipPct: number | null;
  netInsiderShares6M: number | null;
  insiderBuyTxCount6M: number | null;
  insiderSellTxCount6M: number | null;
  shareDilutionYoYPct: number | null; // positive = dilution, negative = buyback reduction
  analystTargetPrice: number | null;
  analystCount: number | null;

  // Historical series & peers
  annualHistory: FundamentalHistoryPoint[];
  quarterlyHistory: FundamentalHistoryPoint[];
  peerSymbols: string[];
}

export interface FundamentalAnalysisResult {
  symbol: string;
  companyName: string;
  exchange: string | null;
  sector: string | null;
  industry: string | null;
  industryBucket: IndustryBucket;
  industryBucketLabel: string;
  country: string | null;
  website: string | null;
  currency: string;
  price: number | null;
  marketCap: number | null;
  enterpriseValue: number | null;
  latestReportingPeriod: string | null;
  fetchedAt: string;
  dataSource: 'yahoo-finance' | 'sec-edgar' | 'yahoo-sec-blended';
  sourceNotes: string[];

  overallScore: number; // 0-100 rounded
  classification: FundamentalClassification;
  verdict: FundamentalVerdict;
  dataCompletenessPct: number; // % of non-null tracked metrics

  categories: {
    profitability: FundamentalCategoryScore;
    growth: FundamentalCategoryScore;
    financialHealth: FundamentalCategoryScore;
    valuation: FundamentalCategoryScore;
    management: FundamentalCategoryScore;
  };

  sections: {
    profitability: FundamentalMetricItem[]; // A
    growth: FundamentalMetricItem[]; // B
    financialHealth: FundamentalMetricItem[]; // C
    valuation: FundamentalMetricItem[]; // D
    management: FundamentalMetricItem[]; // E
    competitiveAdvantage: FundamentalMetricItem[]; // F
  };

  annualHistory: FundamentalHistoryPoint[];
  quarterlyHistory: FundamentalHistoryPoint[];
  competitors: CompetitorComparison[];
  thesis: FundamentalThesis;
  rankingReasons: string[];
  raw: RawFundamentalPayload;
}

export type FundamentalQualityFilter = 'good' | 'bad' | 'all';

export type MarketCapFilter =
  | 'all'
  | 'mega' // >= $200B
  | 'large' // $10B - $200B
  | 'mid' // $2B - $10B
  | 'small' // $300M - $2B
  | 'micro'; // < $300M

export type FundamentalQualityClass = FundamentalClassification;
export type FundamentalVerdictClass = FundamentalVerdict;
export type MarketCapBucket = 'ALL' | 'MEGA' | 'LARGE' | 'MID' | 'SMALL' | 'MICRO';

export type FundamentalSortBy =
  | 'highest_score'
  | 'lowest_score'
  | 'highest_growth'
  | 'best_valuation'
  | 'best_profitability'
  | 'lowest_risk';

export interface FundamentalScreenerFilters {
  qualityFilter: FundamentalQualityFilter;
  marketCap: MarketCapFilter;
  industry: string; // 'ALL' or sector/industry keyword
  country: string; // 'ALL' or country name/code
  minScore: number;
  maxScore: number;
  minRevenueGrowthPct: number | null;
  minEpsGrowthPct: number | null;
  maxPe: number | null;
  maxForwardPe: number | null;
  maxPeg: number | null;
  minRoicPct: number | null;
  maxDebtToEbitda: number | null;
  sortBy: FundamentalSortBy;
  universeScope?: 'whole_market' | 'benchmark';
  customTickers?: string[];
  maxAnalyze?: number;
  startOffset?: number;
  chunkMs?: number;
}

export interface FundamentalScreenerRow {
  ticker: string;
  company: string;
  sector: string | null;
  industry: string | null;
  industryBucketLabel: string;
  country: string | null;
  price: number | null;
  marketCap: number | null;
  overallScore: number;
  classification: FundamentalClassification;
  verdict: FundamentalVerdict;
  valuationScore: number; // normalized 0-100
  profitabilityScore: number; // normalized 0-100
  growthScore: number; // normalized 0-100
  healthScore: number; // normalized 0-100
  managementScore: number; // normalized 0-100
  peRatio: number | null;
  forwardPe: number | null;
  pegRatio: number | null;
  revenueGrowthYoYPct: number | null;
  epsGrowthYoYPct: number | null;
  roicPct: number | null;
  debtToEbitda: number | null;
  freeCashFlowTTM: number | null;
  latestReportingPeriod: string | null;
  dataSource: string;
  rankingReasons: string[];
}
